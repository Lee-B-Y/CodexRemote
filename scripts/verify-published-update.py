"""Read the anonymous static release over HTTPS and verify the full APK checksum."""
import datetime
import hashlib
import json
from pathlib import Path
import urllib.request

base='https://codex.hitlee.de5.net/updates/android/'
http=urllib.request.build_opener(urllib.request.ProxyHandler({}))
expected=json.loads(Path('apps/mobile/artifacts/updates/latest.json').read_text(encoding='utf-8'))
with http.open(base+'latest.json',timeout=20) as response:
    manifest=json.loads(response.read(32769))
    manifest_headers=dict(response.headers)
    assert response.status==200 and response.headers.get('Cache-Control')=='no-store'
assert manifest==expected
pages=[]
for path in ['', 'index.html']:
    with http.open(base+path,timeout=20) as response:
        text=response.read(32768).decode('utf-8')
        assert response.status==200 and response.headers.get('Cache-Control')=='no-store'
        assert manifest['versionName'] in text and manifest['apkUrl'] in text
        pages.append({'path':path,'status':response.status,'cacheControl':response.headers.get('Cache-Control')})
digest=hashlib.sha256()
size=0
with http.open(manifest['apkUrl'],timeout=30) as response:
    assert response.status==200 and 'immutable' in response.headers.get('Cache-Control','')
    assert response.headers.get_content_type()=='application/vnd.android.package-archive'
    while chunk:=response.read(1024*1024):
        size+=len(chunk)
        assert size<=160*1024*1024
        digest.update(chunk)
assert digest.hexdigest()==manifest['sha256']
report={'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'version':manifest['versionName'],
        'versionCode':manifest['versionCode'],'manifestAnonymous':True,'manifestNoStore':True,
        'pages':pages,'apkBytes':size,'apkSha256':digest.hexdigest(),'fullDownloadVerified':True,
        'phoneInstalled':False,'phoneUnavailable':True}
release_suffix=manifest['versionName'].rsplit('-',1)[-1].replace('.','')
Path('evidence/published-update-'+release_suffix+'.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=2))
