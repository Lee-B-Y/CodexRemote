"""Publish a signed CodexRemote Windows release with an immutable ZIP."""
import argparse
import base64
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


MAX_MANIFEST_BYTES = 32 * 1024
MAX_ARTIFACT_BYTES = 160 * 1024 * 1024
DEFAULT_DESTINATION = Path('/opt/codex-remote/updates/windows')
DEFAULT_PUBLIC_KEY = Path('/etc/codex-remote/windows-updates-public.pem')
DEFAULT_BACKUP_ROOT = Path('/var/backups/codex-remote')
ED25519_SPKI_PREFIX = bytes.fromhex('302a300506032b6570032100')


def unique_json(raw):
    def object_without_duplicates(pairs):
        result = {}
        for name, value in pairs:
            if name in result:
                raise ValueError('Duplicate field in release JSON: ' + name)
            result[name] = value
        return result

    return json.loads(raw.decode('utf-8'), object_pairs_hook=object_without_duplicates)


def canonical_base64(value):
    if not isinstance(value, str):
        raise ValueError('Expected a base64 string')
    decoded = base64.b64decode(value, validate=True)
    if base64.b64encode(decoded).decode('ascii') != value:
        raise ValueError('Noncanonical base64')
    return decoded


def read_capped(path, limit):
    with path.open('rb') as source:
        raw = source.read(limit + 1)
    if not raw or len(raw) > limit:
        raise ValueError('Metadata is empty or exceeds the size limit')
    return raw


def verify_release(raw, public_key):
    envelope = unique_json(raw)
    if not isinstance(envelope, dict) or envelope.keys() != {'signed', 'signature'}:
        raise ValueError('Invalid release envelope')
    signed = canonical_base64(envelope['signed'])
    signature = canonical_base64(envelope['signature'])
    if not signed or len(signature) != 64:
        raise ValueError('Invalid Ed25519 signature')

    # Validate the pinned key's SPKI type before handing it to OpenSSL. Keep
    # the exact checked bytes together with the signature for verification.
    pem = read_capped(public_key, 4096)
    lines = pem.strip().splitlines()
    if not lines or lines[0] != b'-----BEGIN PUBLIC KEY-----' or lines[-1] != b'-----END PUBLIC KEY-----':
        raise ValueError('Expected a pinned Ed25519 public key in SPKI PEM format')
    der = canonical_base64(b''.join(lines[1:-1]).decode('ascii'))
    if not der.startswith(ED25519_SPKI_PREFIX) or len(der) != len(ED25519_SPKI_PREFIX) + 32:
        raise ValueError('Expected a pinned Ed25519 public key')
    with tempfile.TemporaryDirectory(prefix='cmr-windows-signature-') as name:
        workspace = Path(name)
        (workspace / 'public.pem').write_bytes(pem)
        (workspace / 'release.bin').write_bytes(signed)
        (workspace / 'release.sig').write_bytes(signature)
        result = subprocess.run(
            ['openssl', 'pkeyutl', '-verify', '-pubin', '-inkey', 'public.pem',
             '-rawin', '-in', 'release.bin', '-sigfile', 'release.sig'],
            cwd=workspace, timeout=15, capture_output=True,
        )
        if result.returncode:
            raise ValueError('Release signature does not match the pinned public key')

    manifest = unique_json(signed)
    if (not isinstance(manifest, dict)
            or manifest.keys() != {'schemaVersion', 'product', 'sequence', 'version', 'artifact', 'bytes', 'sha256'}
            or type(manifest['schemaVersion']) is not int or manifest['schemaVersion'] != 1
            or manifest['product'] != 'codexremote-windows'
            or type(manifest['sequence']) is not int or not 1 <= manifest['sequence'] <= 2_100_000_000
            or not isinstance(manifest['version'], str) or not 1 <= len(manifest['version'].strip()) <= 80
            or type(manifest['bytes']) is not int or not 1 <= manifest['bytes'] <= MAX_ARTIFACT_BYTES
            or not isinstance(manifest['sha256'], str) or not re.fullmatch(r'[a-f0-9]{64}', manifest['sha256'])):
        raise ValueError('Invalid signed release manifest')
    expected = f"codexremote-windows-{manifest['sequence']}-{manifest['sha256'][:12]}.zip"
    if manifest['artifact'] != expected:
        raise ValueError('Invalid immutable ZIP filename')
    return manifest, signed


def verified_copy(source, manifest, output=None):
    if source.is_symlink() or not source.is_file():
        raise ValueError('Expected a regular immutable ZIP file')
    digest = hashlib.sha256()
    size = 0
    with source.open('rb') as payload:
        for chunk in iter(lambda: payload.read(1024 * 1024), b''):
            size += len(chunk)
            if size > manifest['bytes']:
                raise ValueError('ZIP hash or size mismatch')
            digest.update(chunk)
            if output:
                output.write(chunk)
    if size != manifest['bytes'] or digest.hexdigest() != manifest['sha256']:
        raise ValueError('ZIP hash or size mismatch')


@contextlib.contextmanager
def publishing_lock(destination):
    # Lock survives rename of latest.json and is released when the process exits.
    with (destination / '.publish.lock').open('a+b') as lock:
        if os.name == 'nt':
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def sync_directory(directory):
    if os.name != 'nt':
        descriptor = os.open(str(directory), os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def publish(source, destination, public_key, backup_root):
    data = read_capped(source / 'latest.json', MAX_MANIFEST_BYTES)
    manifest, signed = verify_release(data, public_key)
    artifact = manifest['artifact']
    destination.mkdir(parents=True, exist_ok=True, mode=0o755)
    latest, target = destination / 'latest.json', destination / artifact
    with publishing_lock(destination):
        current_data = None
        if latest.exists():
            current_data = read_capped(latest, MAX_MANIFEST_BYTES)
            current, current_signed = verify_release(current_data, public_key)
            if current['sequence'] > manifest['sequence'] or (
                    current['sequence'] == manifest['sequence'] and current_signed != signed):
                raise ValueError('Release sequence must increase')
        with tempfile.TemporaryDirectory(prefix='.publishing-', dir=destination) as name:
            staging = Path(name)
            staged_zip = staging / artifact
            with staged_zip.open('xb') as output:
                verified_copy(source / artifact, manifest, output)
                output.flush()
                os.fsync(output.fileno())
            if target.exists():
                verified_copy(target, manifest)
            else:
                staged_zip.chmod(0o644)
                os.link(staged_zip, target)
                sync_directory(destination)
            changed = current_data != data
            if changed:
                if current_data is not None:
                    backup_root.mkdir(parents=True, exist_ok=True, mode=0o700)
                    backup = Path(tempfile.mkdtemp(prefix='windows-update-release-', dir=backup_root))
                    (backup / 'latest.json').write_bytes(current_data)
                staged_latest = staging / 'latest.json'
                with staged_latest.open('xb') as output:
                    output.write(data)
                    output.flush()
                    os.fsync(output.fileno())
                staged_latest.chmod(0o644)
                os.replace(staged_latest, latest)
                sync_directory(destination)
    return {'changed': changed, 'sequence': manifest['sequence'],
            'artifact': str(target), 'manifest': str(latest), 'sha256': manifest['sha256']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path, help='Directory containing the signed latest.json and ZIP')
    parser.add_argument('--public-key', default=DEFAULT_PUBLIC_KEY, type=Path, help='Previously trusted Ed25519 SPKI PEM')
    args = parser.parse_args()
    print(json.dumps(publish(args.source, DEFAULT_DESTINATION, args.public_key, DEFAULT_BACKUP_ROOT)))


if __name__ == '__main__':
    main()
