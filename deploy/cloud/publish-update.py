"""Publish a prepared release atomically on the private host; APK first, latest.json last."""
import argparse
import datetime
import hashlib
from html import escape
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

BASE_URL = 'https://codex.hitlee.de5.net/updates/android/'


def atomic_publish(source, destination):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=destination.parent, prefix='.publishing-', delete=False) as output:
            temporary = Path(output.name)
            if isinstance(source, bytes):
                output.write(source)
            else:
                with source.open('rb') as input_file:
                    shutil.copyfileobj(input_file, output)
            output.flush()
            os.fsync(output.fileno())
        temporary.chmod(0o644)
        os.replace(temporary, destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def render_landing_page(manifest):
    version = escape(manifest['versionName'])
    code = manifest['versionCode']
    notes = escape(manifest.get('notes') or '暂无更新说明。')
    apk_url = escape(manifest['apkUrl'], quote=True)
    digest = escape(manifest['sha256'])
    return f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Codex Remote Android 下载</title>
<style>
body{{font-family:system-ui,sans-serif;margin:0;padding:28px 20px;background:#11151a;color:#edf1f6;line-height:1.65}}
main{{max-width:660px;margin:auto}}h1{{font-size:26px}}h2{{font-size:18px;margin-top:28px}}
a{{display:inline-block;padding:12px 20px;background:#b8edca;color:#13261b;border-radius:10px;font-weight:600;text-decoration:none}}
pre{{font-family:inherit;white-space:pre-wrap;overflow-wrap:anywhere}}code{{font-size:13px;overflow-wrap:anywhere}}
.muted{{color:#b3bdca}}
</style></head><body><main>
<h1>Codex Remote Android 下载</h1>
<p>最新版本：<strong>{version}</strong>（{code}）</p>
<p><a href="{apk_url}" download>下载 Android APK</a></p>
<p class="muted">本页由云端独立提供，电脑离线或 App 界面无法打开时仍可下载。</p>
<h2>更新说明</h2><pre>{notes}</pre>
<h2>安装提示</h2>
<p>请使用与现有 App 相同签名的新版 APK 覆盖安装，无需先卸载，以保留连接信息和本地缓存。Android 会要求确认安装；首次可能需要允许当前浏览器安装未知应用。</p>
<h2>APK SHA256</h2><code>{digest}</code>
</main></body></html>
'''.encode('utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path, help='Directory containing prepared latest.json and APK')
    parser.add_argument('--destination', default='/opt/codex-remote/updates/android', type=Path)
    args = parser.parse_args()
    manifest_file = args.source / 'latest.json'
    if manifest_file.stat().st_size > 32768:
        raise ValueError('Manifest exceeds client size limit')
    manifest = json.loads(manifest_file.read_text(encoding='utf-8'))
    code = manifest.get('versionCode')
    if (manifest.get('schemaVersion') != 1 or manifest.get('packageName') != 'dev.codexmobile.remote'
            or type(code) is not int or not 1 <= code <= 2_100_000_000
            or not isinstance(manifest.get('versionName'), str) or not 1 <= len(manifest['versionName'].strip()) <= 80
            or not re.fullmatch(r'[a-f0-9]{64}', manifest.get('sha256', ''))
            or not re.fullmatch(re.escape(BASE_URL) + r'[A-Za-z0-9][A-Za-z0-9._-]*\.apk', manifest.get('apkUrl', ''))
            or ('notes' in manifest and (not isinstance(manifest['notes'], str) or len(manifest['notes']) > 8000))):
        raise ValueError('Invalid release manifest')
    filename = manifest['apkUrl'][len(BASE_URL):]
    apk = args.source / filename
    if not 0 < apk.stat().st_size <= 160 * 1024 * 1024:
        raise ValueError('APK exceeds client size limit or is empty')
    digest = hashlib.sha256(apk.read_bytes()).hexdigest()
    if digest != manifest['sha256'] or str(code) not in filename or digest[:12] not in filename:
        raise ValueError('APK hash or immutable versioned filename mismatch')
    args.destination.mkdir(parents=True, exist_ok=True, mode=0o755)
    latest = args.destination / 'latest.json'
    if latest.exists():
        previous = json.loads(latest.read_text(encoding='utf-8'))
        if previous['versionCode'] > code or (previous['versionCode'] == code and previous['sha256'] != digest):
            raise ValueError('Refusing rollback or replacement without a versionCode increase')
        backup = Path('/var/backups/codex-remote') / ('update-release-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
        backup.mkdir(parents=True, mode=0o700)
        shutil.copy2(latest, backup / 'latest.json')
        landing = args.destination / 'index.html'
        if landing.exists():
            shutil.copy2(landing, backup / 'index.html')
    target = args.destination / filename
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() != digest:
        raise ValueError('Refusing to overwrite a different immutable APK')
    atomic_publish(apk, target)
    # Both discovery documents refer to an already complete immutable APK.
    # Retain older APKs so in-flight readers of either document remain valid.
    landing = args.destination / 'index.html'
    atomic_publish(render_landing_page(manifest), landing)
    atomic_publish(manifest_file, latest)
    print(json.dumps({'versionCode': code, 'apk': str(target), 'manifest': str(latest), 'landingPage': str(landing), 'sha256': digest}))


if __name__ == '__main__':
    main()
