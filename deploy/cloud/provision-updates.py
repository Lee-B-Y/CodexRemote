"""Install static update locations on the private cloud. Defaults to a preview; --apply backs up, tests and reloads Nginx."""
import argparse
import datetime
import json
from pathlib import Path
import shutil
import subprocess

SITE = Path('/etc/nginx/sites-enabled/zz-codex-remote')
DIRECTORY = Path('/opt/codex-remote/updates/android')
BLOCK = '''    # BEGIN CodexRemote independent Android updates
    location = /updates/android/ {
        root /opt/codex-remote;
        index index.html;
        try_files $uri $uri/ =404;
        add_header Cache-Control "no-store" always;
        limit_except GET { deny all; }
    }
    location = /updates/android/index.html {
        root /opt/codex-remote;
        try_files $uri =404;
        default_type text/html;
        charset utf-8;
        add_header Cache-Control "no-store" always;
        limit_except GET { deny all; }
    }
    location = /updates/android/latest.json {
        root /opt/codex-remote;
        try_files $uri =404;
        default_type application/json;
        add_header Cache-Control "no-store" always;
        add_header Access-Control-Allow-Origin "*" always;
        limit_except GET { deny all; }
    }
    location ^~ /updates/android/ {
        root /opt/codex-remote;
        try_files $uri =404;
        autoindex off;
        types { application/vnd.android.package-archive apk; }
        default_type application/octet-stream;
        add_header Cache-Control "public, max-age=31536000, immutable";
        add_header Access-Control-Allow-Origin "*" always;
        limit_except GET { deny all; }
    }
    # END CodexRemote independent Android updates
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not args.apply:
        print(BLOCK)
        print('Preview only. Run on the private Alibaba host with --apply to install.')
        return
    original = SITE.read_text()
    if '# BEGIN CodexRemote independent Android updates' in original:
        if BLOCK not in original:
            raise RuntimeError('Existing update locations differ; inspect before changing them.')
        print(json.dumps({'changed': False, 'directory': str(DIRECTORY)}))
        return
    anchor = '    location = /ws '
    if original.count(anchor) != 1 or '/updates/android/' in original:
        raise RuntimeError('Unexpected Nginx configuration; inspect before changing it.')
    backup = Path('/var/backups/codex-remote') / ('updates-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    backup.mkdir(parents=True, mode=0o700)
    shutil.copy2(SITE, backup / SITE.name)
    DIRECTORY.mkdir(parents=True, exist_ok=True, mode=0o755)
    SITE.write_text(original.replace(anchor, BLOCK + anchor, 1))
    try:
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
    except Exception:
        shutil.copy2(backup / SITE.name, SITE)
        subprocess.run(['nginx', '-t'], check=False)
        # A failed reload leaves the previous configuration active. Restoring the
        # file is sufficient; do not reload any unrelated service.
        raise
    print(json.dumps({'changed': True, 'backup': str(backup), 'directory': str(DIRECTORY)}))


if __name__ == '__main__':
    main()
