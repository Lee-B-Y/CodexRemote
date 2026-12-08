"""Pinned API 36 packages, checksums from Google's repository2-3.xml."""
import hashlib
import shutil
import urllib.request
from pathlib import Path
from zipfile import ZipFile

base=Path(__file__).resolve().parents[3]/'build-tools'
sdk=base/'sdk'
downloads=base/'downloads'
downloads.mkdir(parents=True,exist_ok=True)
packages=[('platform-36_r02.zip','2c1a80dd4d9f7d0e6dd336ec603d9b5c55a6f576',sdk/'platforms'/'android-36'),
          ('build-tools_r36_windows.zip','f16ccffd34de8790dede813a6c7d8e2c11a27b50',sdk/'build-tools'/'36.0.0')]
for name,expected,target in packages:
    if target.exists():
        print(str(target)+' already exists',flush=True)
        continue
    archive=downloads/name
    if not archive.exists():
        print('Downloading '+name,flush=True)
        with urllib.request.urlopen('https://dl.google.com/android/repository/'+name,timeout=45) as source,archive.open('wb') as output:
            shutil.copyfileobj(source,output)
    if hashlib.sha1(archive.read_bytes()).hexdigest()!=expected:
        raise ValueError('SDK checksum mismatch: '+name)
    extraction=downloads/(name+'.extracted')
    extraction.mkdir(exist_ok=True)
    with ZipFile(archive) as zipped:
        for entry in zipped.infolist():
            try:
                (extraction/entry.filename).resolve().relative_to(extraction.resolve())
            except ValueError:
                raise ValueError('Unsafe archive path')
        zipped.extractall(extraction)
    roots=[p for p in extraction.iterdir() if p.is_dir()]
    assert len(roots)==1,roots
    target.parent.mkdir(parents=True,exist_ok=True)
    shutil.move(str(roots[0]),str(target))
    print('Installed '+str(target),flush=True)
# Reuse this user's already accepted Android SDK license, without accepting new terms.
shutil.copytree(Path('D:/Program_software/Android/SDK/licenses'),sdk/'licenses',dirs_exist_ok=True)
print('SDK ready: '+str(sdk),flush=True)
