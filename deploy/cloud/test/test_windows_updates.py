import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import Mock


def load_script(name):
    file = Path(__file__).resolve().parents[1] / (name + '.py')
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


publisher = load_script('publish-windows-update')
provisioner = load_script('provision-windows-updates')


@unittest.skipUnless(shutil.which('openssl'), 'OpenSSL required for signing fixtures')
class PublisherTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.private_key = self.root / 'private.pem'
        self.public_key = self.root / 'public.pem'
        self.destination = self.root / 'public'
        self.backups = self.root / 'backups'
        self.openssl('genpkey', '-algorithm', 'Ed25519', '-out', self.private_key)
        self.openssl('pkey', '-in', self.private_key, '-pubout', '-out', self.public_key)

    def openssl(self, *args):
        subprocess.run(['openssl', *map(str, args)], check=True, capture_output=True, timeout=15)

    def release(self, sequence, contents=b'zip contents', **manifest_overrides):
        source = Path(tempfile.mkdtemp(dir=self.root))
        digest = hashlib.sha256(contents).hexdigest()
        artifact = f'codexremote-windows-{sequence}-{digest[:12]}.zip'
        manifest = dict(schemaVersion=1, product='codexremote-windows', sequence=sequence,
                        version=f'1.{sequence}.0', artifact=artifact, bytes=len(contents),
                        sha256=digest)
        manifest.update(manifest_overrides)
        raw = json.dumps(manifest).encode()
        raw_file, signature = source / 'raw.json', source / 'signature'
        raw_file.write_bytes(raw)
        self.openssl('pkeyutl', '-sign', '-rawin', '-inkey', self.private_key,
                     '-in', raw_file, '-out', signature)
        (source / 'latest.json').write_text(json.dumps({
            'signed': base64.b64encode(raw).decode(),
            'signature': base64.b64encode(signature.read_bytes()).decode(),
        }), encoding='utf-8')
        (source / artifact).write_bytes(contents)
        return source, artifact

    def publish(self, source):
        return publisher.publish(source, self.destination, self.public_key, self.backups)

    def test_new_release_replaces_manifest_and_preserves_previous_artifact(self):
        first, original = self.release(1)
        self.publish(first)
        second, new = self.release(2, b'new bytes')
        self.publish(second)
        self.publish(second)
        self.assertEqual((self.destination / 'latest.json').read_bytes(),
                         (second / 'latest.json').read_bytes())
        self.assertEqual((self.destination / original).read_bytes(), b'zip contents')
        self.assertEqual((self.destination / new).read_bytes(), b'new bytes')
        saved = list(self.backups.glob('*/latest.json'))
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0].read_bytes(), (first / 'latest.json').read_bytes())

    def test_tampered_artifact_or_signature_never_changes_latest(self):
        first, _ = self.release(1)
        self.publish(first)
        second, artifact = self.release(2)
        (second / artifact).write_bytes(b'zip tampered')
        with self.assertRaisesRegex(ValueError, 'hash'):
            self.publish(second)
        envelope = json.loads((second / 'latest.json').read_text(encoding='utf-8'))
        envelope['signature'] = base64.b64encode(bytes(64)).decode()
        (second / 'latest.json').write_text(json.dumps(envelope), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'signature'):
            self.publish(second)
        self.assertEqual((self.destination / 'latest.json').read_bytes(),
                         (first / 'latest.json').read_bytes())
        self.assertFalse((self.destination / artifact).exists())

    def test_refuses_downgrade_or_a_second_release_with_same_sequence(self):
        current, _ = self.release(2)
        self.publish(current)
        for sequence in (1, 2):
            alternative, _ = self.release(sequence, b'alternative')
            with self.assertRaisesRegex(ValueError, 'sequence'):
                self.publish(alternative)

    def test_refuses_invalid_artifact_path_even_if_signed(self):
        source, _ = self.release(1, artifact='../private.zip')
        with self.assertRaisesRegex(ValueError, 'filename'):
            self.publish(source)
        self.assertFalse((self.destination / 'latest.json').exists())


class ProvisionerTests(unittest.TestCase):
    def test_installs_once_and_restores_configuration_when_validation_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            site, updates, backups = root / 'site.conf', root / 'windows', root / 'backups'
            original = 'server {\n    location = /ws { return 200; }\n}\n'
            site.write_text(original, encoding='utf-8')
            failed = Mock(side_effect=subprocess.CalledProcessError(1, ['nginx', '-t']))
            with self.assertRaises(subprocess.CalledProcessError):
                provisioner.install(site, updates, backups, failed)
            self.assertEqual(site.read_text(encoding='utf-8'), original)
            runner = Mock()
            self.assertTrue(provisioner.install(site, updates, backups, runner)['changed'])
            self.assertFalse(provisioner.install(site, updates, backups, runner)['changed'])
            self.assertEqual(runner.call_count, 2)


if __name__ == '__main__':
    unittest.main()
