import json
import base64
import contextlib
import importlib.util
import io
from pathlib import Path
import re
import socket
import struct
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'shared_hosts.py'
spec = importlib.util.spec_from_file_location('shared_hosts', SCRIPT)
cloud = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloud)
KEY = 'ssh-ed25519 ' + base64.b64encode(struct.pack('>I', 11) + b'ssh-ed25519' + struct.pack('>I', 32) + bytes(range(32))).decode()


def primary():
    return {'id': 'lee-main', 'nickname': 'Lee', 'token': 'A' * 64,
            'port': 18787, 'sshUser': 'codex-remote-tunnel', 'enabled': True}


def request():
    return {'schemaVersion': 1, 'id': 'laptop', 'nickname': 'Laptop',
            'token': 'b' * 64, 'publicKey': KEY}


def registry():
    return cloud.add_host({'schemaVersion': 1, 'hosts': [primary()]}, request(), lambda port: True)


def ws_token(token):
    return base64.urlsafe_b64encode(token.encode()).decode().rstrip('=')


SITE = '''server {
    listen 80;
    location / { return 308 https://codex.hitlee.de5.net$request_uri; }
}
server {
    listen 443 ssl;
    access_log off;
    location = /edge-health { return 200 '{"ok":true}'; }
    # BEGIN CodexRemote independent Android updates
    location = /updates/android/ { root /opt/codex-remote; index index.html; }
    location = /updates/android/index.html { root /opt/codex-remote; }
    location = /updates/android/latest.json { root /opt/codex-remote; }
    location ^~ /updates/android/ { root /opt/codex-remote; types { application/vnd.android.package-archive apk; } }
    # END CodexRemote independent Android updates
    location = /diagnostics { alias /var/lib/server-overview/codex-health.json; }
    location = /health { proxy_pass http://127.0.0.1:18787; }
    location = / { return 200 'Entry'; }
    location = /ws { proxy_pass http://127.0.0.1:18787; }
    location ^~ /api/files/ { proxy_pass http://127.0.0.1:18787; }
    location / { return 404; }
}
'''


def map_match(config, variable, value):
    """Evaluate emitted regex entries; actual Nginx is exercised by integration tests."""
    start = config.index(' ' + variable + ' {')
    end = config.index('\n}', start)
    for pattern, target in re.findall(r'^    "~([^"\n]*)" (127\.0\.0\.1:\d+);$', config[start:end], re.M):
        if re.search(pattern, value):
            return target
    return None


class RoutingTests(unittest.TestCase):
    def test_registered_credentials_select_only_their_own_loopback(self):
        config = cloud.render_maps(registry())
        for token, port in [('A' * 64, 18787), ('b' * 64, 18788)]:
            self.assertEqual(map_match(config, '$cmr_ws_upstream', '|codex-mobile-v1, token.' + ws_token(token)), '127.0.0.1:' + str(port))
            self.assertEqual(map_match(config, '$cmr_http_upstream', '|Bearer ' + token), '127.0.0.1:' + str(port))

    def test_websocket_rejects_ambiguous_missing_and_wrong_case_tokens(self):
        config = cloud.render_maps(registry())
        token = ws_token('A' * 64)
        values = ['', '|', '|token.' + token, '|codex-mobile-v1, token.' + token.lower(),
                  '|Codex-mobile-v1, token.' + token, '|codex-mobile-v1, TOKEN.' + token,
                  '|codex-mobile-v1, token.' + token + ', token.' + 'b' * 64,
                  '|codex-mobile-v1, token.' + token + ', codex-mobile-v1, token.' + token,
                  'Bearer ' + token + '|codex-mobile-v1, token.' + token,
                  '|codex-mobile-v1, token.' + token + '.evil']
        for value in values:
            with self.subTest(value=value):
                self.assertIsNone(map_match(config, '$cmr_ws_upstream', value))
        self.assertEqual(map_match(config, '$cmr_ws_upstream', '|codex-mobile-v1 \t,\ttoken.' + token), '127.0.0.1:18787')

    def test_http_rejects_duplicate_or_mixed_credentials(self):
        config = cloud.render_maps(registry())
        for value in ['', '|Bearer', '|bearer ' + 'A' * 64, '|Bearer ' + 'a' * 64,
                      '|Bearer ' + 'A' * 64 + ', Bearer ' + 'b' * 64,
                      'codex-mobile-v1, token.' + 'b' * 64 + '|Bearer ' + 'A' * 64,
                      '|Bearer  ' + 'A' * 64, '|Bearer ' + 'A' * 64 + ' extra']:
            with self.subTest(value=value):
                self.assertIsNone(map_match(config, '$cmr_http_upstream', value))

    def test_disabled_tokens_have_no_route_but_keep_their_port_reserved(self):
        value = registry()
        value['hosts'][1]['enabled'] = False
        self.assertIsNone(map_match(cloud.render_maps(value), '$cmr_ws_upstream', '|codex-mobile-v1, token.' + ws_token('b' * 64)))
        self.assertEqual(cloud.choose_port(value, lambda port: True), 18789)

    def test_site_preserves_all_existing_static_sections(self):
        updated = cloud.render_site(SITE)
        start = SITE.index('    # BEGIN')
        end = SITE.index('    # END') + len('    # END CodexRemote independent Android updates')
        self.assertIn(SITE[start:end], updated)
        self.assertIn("location = /edge-health { return 200 '{\"ok\":true}'; }", updated)
        self.assertIn("location = / { return 200 'Entry'; }", updated)
        self.assertIn('location / { return 404; }', updated)
        self.assertNotIn('proxy_pass http://127.0.0.1:18787', updated)
        self.assertNotIn('alias /var/lib/server-overview', updated)
        self.assertEqual(cloud.render_site(updated), updated)

    def test_file_upload_preflight_allows_existing_filename_header(self):
        config = cloud.render_site(SITE)
        self.assertIn('Authorization, Content-Type, X-CMR-Filename', config)

    def test_unexpected_duplicate_or_missing_locations_are_not_overwritten(self):
        for original in [SITE.replace('location = /health', 'location = /missing'), SITE + 'location = /ws { return 200; }', SITE.replace('location / { return 404; }', 'location / { proxy_pass http://evil; }')]:
            with self.subTest(original=original):
                with self.assertRaises(cloud.InvalidInput):
                    cloud.render_site(original)


class RegistryTests(unittest.TestCase):
    def test_registry_can_route_imported_hosts_without_storing_their_public_key(self):
        value = registry()
        del value['hosts'][1]['publicKey']
        self.assertEqual(map_match(cloud.render_maps(value), '$cmr_http_upstream', '|Bearer ' + 'b' * 64), '127.0.0.1:18788')

    def test_schema_boolean_is_not_an_integer_version(self):
        for value in [{'schemaVersion': True, 'hosts': [primary()]}, dict(request(), schemaVersion=True)]:
            with self.assertRaises(cloud.InvalidInput):
                if 'hosts' in value:
                    cloud.validate_registry(value)
                else:
                    cloud.validate_request(value)

    def test_registration_rejects_id_token_port_and_upstream_injection(self):
        bads = [dict(id='x;proxy_pass'), dict(token='a' * 31), dict(token='a' * 257),
                dict(token='a' * 32 + '\n'), dict(port='18788'), dict(port=8787),
                dict(port=True), dict(port=18787), dict(sshUser='root'),
                dict(enabled='true'), dict(upstream='http://evil'), dict(publicKey='ssh-ed25519 invalid')]
        for change in bads:
            value = registry()
            value['hosts'][1].update(change)
            with self.subTest(change=change):
                with self.assertRaises(cloud.InvalidInput):
                    cloud.render_maps(value)

    def test_duplicate_identifiers_tokens_or_ports_are_rejected_even_if_disabled(self):
        for key in ['id', 'token', 'port', 'sshUser']:
            value = registry()
            value['hosts'][1][key] = value['hosts'][0][key]
            value['hosts'][1]['enabled'] = False
            with self.subTest(key=key):
                with self.assertRaises(cloud.InvalidInput):
                    cloud.validate_registry(value)
        with self.assertRaises(cloud.InvalidInput):
            cloud.add_host(registry(), request(), lambda port: True)

    def test_registration_assigns_next_available_port_and_returns_no_token(self):
        value = cloud.add_host({'schemaVersion': 1, 'hosts': [primary()]}, request(), lambda port: port != 18788)
        host = value['hosts'][-1]
        self.assertEqual(host['port'], 18789)
        response = cloud.registration_response(host, KEY + ' root@trusted-cloud')
        self.assertEqual(response, {'schemaVersion': 1, 'id': 'laptop', 'nickname': 'Laptop',
                                   'publicUrl': 'https://codex.hitlee.de5.net', 'sshHost': 'hitlee.de5.net',
                                   'sshUser': 'cmr-laptop', 'remotePort': 18789, 'localPort': 8787,
                                   'sshHostKey': KEY})
        self.assertNotIn('b' * 64, json.dumps(response))

    def test_actual_loopback_listener_cannot_be_reused(self):
        with socket.socket() as listener:
            try:
                listener.bind(('127.0.0.1', 18788))
                listener.listen()
            except OSError:
                self.skipTest('Test port already occupied')
            self.assertNotEqual(cloud.choose_port({'schemaVersion': 1, 'hosts': [primary()]}), 18788)

    def test_tunnel_restrictions_allow_only_one_remote_loopback_listener(self):
        config = cloud.render_sshd(registry()['hosts'][1])
        self.assertRegex(config, r'(?m)^Match User cmr-laptop$')
        for directive in ['AllowTcpForwarding remote', 'PermitListen 127.0.0.1:18788',
                          'GatewayPorts no', 'MaxSessions 0', 'PermitOpen none',
                          'PermitTTY no', 'AllowAgentForwarding no', 'PermitUserRC no']:
            self.assertIn('    ' + directive + '\n', config)


class TransactionTests(unittest.TestCase):
    def test_registration_success_and_reload_failure_preserve_existing_host(self):
        for fail_reload in (False, True):
            with self.subTest(fail_reload=fail_reload), tempfile.TemporaryDirectory() as directory, contextlib.ExitStack() as stack:
                root = Path(directory)
                config = root / 'config'
                config.mkdir()
                home_root = root / 'home'
                home_root.mkdir()
                ssh_configs = root / 'sshd'
                ssh_configs.mkdir()
                installed_registry = config / 'hosts.json'
                original_registry = json.dumps({'schemaVersion': 1, 'hosts': [primary()]})
                installed_registry.write_text(original_registry)
                maps = root / 'maps.conf'
                maps.write_text('original map')
                site = root / 'site.conf'
                site.write_text(SITE)
                trusted_key = root / 'trusted.pub'
                trusted_key.write_text(KEY)
                accounts, events = {}, []
                authorized = home_root / 'cmr-laptop' / '.ssh' / 'authorized_keys'

                def account_lookup(name):
                    if name not in accounts:
                        raise KeyError(name)
                    return accounts[name]

                def runner(command):
                    # The fresh account never has a usable key during daemon checks/reloads.
                    if command[0] != 'userdel':
                        self.assertFalse(authorized.exists())
                    events.append(command)
                    if command[0] == 'useradd':
                        home = home_root / command[-1]
                        home.mkdir()
                        accounts[command[-1]] = types.SimpleNamespace(pw_uid=12345, pw_gid=12345, pw_dir=str(home))
                    elif command[0] == 'userdel':
                        del accounts[command[-1]]
                    elif command[:2] == ['/usr/sbin/sshd', '-T']:
                        return ('authenticationmethods publickey\npasswordauthentication no\nkbdinteractiveauthentication no\n'
                                'allowtcpforwarding remote\ngatewayports no\npermitlisten 127.0.0.1:18788\npermitopen none\n'
                                'permittty no\nx11forwarding no\nallowagentforwarding no\npermituserrc no\nmaxsessions 0\n')
                    elif command == ['systemctl', 'reload', 'nginx'] and fail_reload and events.count(command) == 1:
                        raise RuntimeError('intentional reload failure')
                    return ''

                # Substitute only OS account/service boundaries; all file writes and rollback are real.
                stack.enter_context(patch.dict(sys.modules, {'pwd': types.SimpleNamespace(getpwnam=account_lookup),
                                                             'fcntl': types.SimpleNamespace(LOCK_EX=2, flock=lambda *args: None)}))
                for key, value in {'ROOT': config, 'REGISTRY': installed_registry, 'MAPS': maps, 'SITE': site,
                                   'HOST_KEY': trusted_key, 'HOME_ROOT': home_root, 'SSH_CONFIG_DIR': ssh_configs,
                                   'BACKUPS': root / 'backups', 'run': runner}.items():
                    stack.enter_context(patch.object(cloud, key, value))
                stack.enter_context(patch.object(cloud.os, 'chown', lambda *args: None, create=True))
                stack.enter_context(patch.object(cloud.subprocess, 'run', lambda *args, **kwargs: types.SimpleNamespace(returncode=1)))
                stack.enter_context(contextlib.redirect_stderr(io.StringIO()))
                if fail_reload:
                    with self.assertRaises(RuntimeError):
                        cloud.apply_action('register', request())
                    self.assertEqual(installed_registry.read_text(), original_registry)
                    self.assertEqual(maps.read_text(), 'original map')
                    self.assertEqual(site.read_text(), SITE)
                    self.assertFalse(authorized.exists())
                    self.assertFalse((home_root / 'cmr-laptop').exists())
                    self.assertEqual(accounts, {})
                    self.assertEqual(list(ssh_configs.iterdir()), [])
                else:
                    response = cloud.apply_action('register', request())
                    self.assertEqual(response['sshUser'], 'cmr-laptop')
                    self.assertEqual(response['remotePort'], 18788)
                    self.assertEqual(json.loads(installed_registry.read_text())['hosts'][0], primary())
                    self.assertTrue(authorized.read_text().startswith('restrict,port-forwarding,permitlisten="127.0.0.1:18788" ssh-ed25519 '))
                    self.assertNotIn('b' * 64, json.dumps(response))

    def test_revocation_failure_retains_tight_ssh_policy_but_restores_other_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            registry_path = root / 'registry'
            registry_path.write_text('old registry')
            ssh_path = root / 'sshd.conf'
            def fail():
                raise RuntimeError('failure')
            with self.assertRaisesRegex(RuntimeError, 'Rollback incomplete'):
                cloud.install_transaction([(registry_path, 'new registry', 0o600), (ssh_path, 'restricted ssh', 0o600)], root / 'backup',
                                          lambda command: None, finalizer=fail, revoker=fail,
                                          restricted_paths=[ssh_path])
            self.assertEqual(registry_path.read_text(), 'old registry')
            self.assertEqual(ssh_path.read_text(), 'restricted ssh')

    def test_cleanup_failure_still_restores_registry_and_maps(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / 'registry'
            config.write_text('old registry')
            def fail():
                raise RuntimeError('failure')
            with self.assertRaises(RuntimeError):
                cloud.install_transaction([(config, 'new registry', 0o600)], root / 'backup',
                                          lambda command: None, finalizer=fail, revoker=fail)
            self.assertEqual(config.read_text(), 'old registry')

    def test_registration_publishes_key_only_after_restricted_configuration_is_loaded(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / 'sshd.conf'
            events = []
            def publish():
                events.append('key-published')
            cloud.install_transaction([(config, 'restricted config', 0o600)], root / 'backup',
                                      lambda command: events.append(command), ssh_changed=True,
                                      finalizer=publish)
            self.assertEqual(events[-1], 'key-published')
            self.assertIn(['systemctl', 'reload', 'ssh'], events[:-1])
            self.assertIn(['systemctl', 'reload', 'nginx'], events[:-1])

    def test_failed_key_publish_revokes_access_before_restoring_old_configuration(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / 'sshd.conf'
            config.write_text('old unrestricted config')
            observed = []
            def publish():
                raise RuntimeError('key publish failed')
            def revoke():
                observed.append(config.read_text())
            with self.assertRaises(RuntimeError):
                cloud.install_transaction([(config, 'new restricted config', 0o600)], root / 'backup',
                                          lambda command: None, ssh_changed=True,
                                          finalizer=publish, revoker=revoke)
            self.assertEqual(observed, ['new restricted config'])
            self.assertEqual(config.read_text(), 'old unrestricted config')

    def test_effective_sshd_config_rejects_global_policy_overriding_per_host_restrictions(self):
        host = registry()['hosts'][1]
        valid = '''authenticationmethods publickey
passwordauthentication no
kbdinteractiveauthentication no
allowtcpforwarding remote
gatewayports no
permitlisten 127.0.0.1:18788
permitopen none
permittty no
x11forwarding no
allowagentforwarding no
permituserrc no
maxsessions 0
'''
        cloud.verify_sshd(host, lambda command: valid)
        for directive in ['allowtcpforwarding remote', 'permitlisten 127.0.0.1:18788', 'maxsessions 0', 'permitopen none']:
            with self.subTest(directive=directive):
                with self.assertRaises(cloud.InvalidInput):
                    cloud.verify_sshd(host, lambda command: valid.replace(directive, directive.replace(directive.split()[-1], 'any')))

    def test_validation_failure_restores_all_existing_files_and_removes_new_files(self):
        for failure in ['nginx-test', 'sshd-test', 'ssh-reload', 'nginx-reload']:
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                existing = root / 'registry'
                existing.write_text('old registry')
                site = root / 'site'
                site.write_text('old site')
                new = root / 'new-map'
                commands = []

                def runner(command):
                    commands.append(command)
                    point = ('nginx-test' if command == ['nginx', '-t'] else
                             'sshd-test' if command == ['/usr/sbin/sshd', '-t'] else
                             command[-1] + '-reload')
                    if point == failure and commands.count(command) == 1:
                        raise RuntimeError('intentional command failure')

                with self.assertRaises(RuntimeError):
                    cloud.install_transaction([(existing, 'new registry', 0o600), (site, 'new site', 0o600), (new, 'secret map', 0o600)], root / 'backup', runner, ssh_changed=True)
                self.assertEqual(existing.read_text(), 'old registry')
                self.assertEqual(site.read_text(), 'old site')
                self.assertFalse(new.exists())
                self.assertEqual((root / 'backup' / '0-registry').read_text(), 'old registry')
                if failure in ['nginx-test', 'sshd-test']:
                    self.assertFalse(any(command[:2] == ['systemctl', 'reload'] for command in commands))

    def test_success_validates_before_reloading_only_needed_service(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / 'map'
            commands = []
            cloud.install_transaction([(config, 'map secret', 0o600)], root / 'backup', commands.append)
            self.assertEqual(config.read_text(), 'map secret')
            self.assertEqual(commands, [['nginx', '-t'], ['systemctl', 'reload', 'nginx']])

    def test_render_sshd_revalidates_input_before_emitting_directives(self):
        host = registry()['hosts'][1]
        host['sshUser'] = 'root\nMatch all'
        with self.assertRaises(cloud.InvalidInput):
            cloud.render_sshd(host)


class PreviewTests(unittest.TestCase):
    def test_bootstrap_preview_never_discloses_token(self):
        request = {'schemaVersion': 1, 'hosts': [{
            'id': 'lee-main', 'nickname': 'Lee', 'token': 'A' * 64,
            'port': 18787, 'sshUser': 'codex-remote-tunnel', 'enabled': True,
        }]}
        result = subprocess.run([sys.executable, str(SCRIPT), 'bootstrap'],
                                input=json.dumps(request), capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)['preview'])
        self.assertNotIn('A' * 64, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
