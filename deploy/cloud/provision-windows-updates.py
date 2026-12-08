"""Preview or install the static CodexRemote Windows update locations in Nginx."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


SITE = Path('/etc/nginx/sites-enabled/zz-codex-remote')
DIRECTORY = Path('/opt/codex-remote/updates/windows')
BACKUP_ROOT = Path('/var/backups/codex-remote')
BEGIN = '# BEGIN CodexRemote independent Windows updates'
BLOCK = r'''    # BEGIN CodexRemote independent Windows updates
    location = /updates/windows/latest.json {
        root /opt/codex-remote;
        try_files $uri =404;
        default_type application/json;
        add_header Cache-Control "no-store" always;
        limit_except GET { deny all; }
    }
    location ^~ /updates/windows/ {
        if ($uri !~ "^/updates/windows/codexremote-windows-[1-9][0-9]{0,9}-[a-f0-9]{12}\.zip$") { return 404; }
        root /opt/codex-remote;
        try_files $uri =404;
        types { application/zip zip; }
        default_type application/octet-stream;
        add_header Cache-Control "public, max-age=31536000, immutable";
        limit_except GET { deny all; }
    }
    # END CodexRemote independent Windows updates
'''


def stage_site(site, original, text):
    staging = None
    try:
        with tempfile.NamedTemporaryFile(
            mode='w', encoding='utf-8', dir=site.parent, prefix='.cmr-windows-', delete=False
        ) as handle:
            staging = Path(handle.name)
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        staging.chmod(original.st_mode & 0o777)
        if os.name != 'nt':
            os.chown(staging, original.st_uid, original.st_gid)
        os.replace(staging, site)
    finally:
        if staging is not None:
            staging.unlink(missing_ok=True)


def install(site, directory, backup_root, run):
    # Keep the sites-enabled symlink intact.
    site = site.resolve(strict=True)
    original = site.read_text(encoding='utf-8')
    identity = site.stat()
    if BEGIN in original:
        if original.count(BEGIN) != 1 or BLOCK not in original:
            raise ValueError('Existing Windows update locations differ. Inspect before replacing.')
        directory.mkdir(parents=True, exist_ok=True, mode=0o755)
        return {'changed': False, 'directory': str(directory)}
    anchor = '    location = /ws '
    if original.count(anchor) != 1 or '/updates/windows/' in original:
        raise ValueError('Unexpected Nginx site configuration. Inspect before changing it.')
    backup_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    backup = Path(tempfile.mkdtemp(prefix='windows-updates-', dir=backup_root))
    shutil.copy2(site, backup / site.name)
    directory.mkdir(parents=True, exist_ok=True, mode=0o755)
    stage_site(site, identity, original.replace(anchor, BLOCK + anchor, 1))
    try:
        run(['nginx', '-t'], check=True)
        run(['systemctl', 'reload', 'nginx'], check=True)
    except Exception:
        stage_site(site, identity, original)
        raise
    return {'changed': True, 'backup': str(backup), 'directory': str(directory)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Back up, validate and reload Nginx')
    args = parser.parse_args()
    if args.apply:
        print(json.dumps(install(SITE, DIRECTORY, BACKUP_ROOT, subprocess.run)))
    else:
        print(BLOCK)
        print('Preview only. Use --apply to install on the CodexRemote cloud host.')


if __name__ == '__main__':
    main()
