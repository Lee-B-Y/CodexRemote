"""Record verified release state, preserving prior documentation and service configuration."""
import argparse
import datetime
import json
import os
from pathlib import Path
import shutil
import tempfile

def write_atomic(target, content):
    mode = target.stat().st_mode & 0o777 if target.exists() else 0o644
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix='.drafts-record-', delete=False) as handle:
        temporary = Path(handle.name)
        handle.write(content.encode('utf-8'))
        handle.flush()
        os.fsync(handle.fileno())
    temporary.chmod(mode)
    os.replace(temporary, target)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--metadata', type=Path, required=True)
    parser.add_argument('--guide', type=Path, required=True)
    args = parser.parse_args()
    metadata = json.loads(args.metadata.read_text(encoding='utf-8-sig'))
    if metadata['androidPublishedVersionCode'] != 1207 or metadata['androidPublishedVersion'] != '0.3.8-lee.7':
        raise ValueError('Unexpected verified Android release')
    published = json.loads(Path('/opt/codex-remote/updates/android/latest.json').read_text())
    if published['sha256'] != metadata['androidApkSha256']:
        raise ValueError('Published checksum does not match the deployment record')
    backup = Path('/var/backups/codex-remote') / ('drafts-sidechats-docs-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    backup.mkdir(mode=0o700)
    targets = [Path('/AGENTS.md'), Path('/opt/codex-remote/README.md'), Path('/opt/codex-remote/state.json')]
    for target in targets:
        shutil.copy2(target, backup / ('root-AGENTS.md' if target == targets[0] else target.name))
    guide = Path('/opt/codex-remote/drafts-sidechats.md')
    if guide.exists():
        shutil.copy2(guide, backup / guide.name)
    note = metadata.pop('documentationNote')
    features = metadata.pop('features')
    for target in targets[:2]:
        old = target.read_text(encoding='utf-8')
        heading, separator, rest = old.partition('\n')
        write_atomic(target, heading + separator + '\n' + note + '\n\n' + rest)
    state = json.loads(targets[2].read_text(encoding='utf-8'))
    state.update(metadata)
    state['draftsSideChatsDocumentationBackup'] = str(backup)
    state['draftsSideChatsUpdatedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    state['mobileFeatures'] = list(dict.fromkeys(state.get('mobileFeatures', []) + features))
    write_atomic(targets[2], json.dumps(state, ensure_ascii=False, indent=2) + '\n')
    write_atomic(guide, args.guide.read_text(encoding='utf-8'))
    print(json.dumps({'backup': str(backup), 'androidVersion': state['androidPublishedVersion'], 'creationMode': state['sideChatCreationMode']}))

if __name__ == '__main__':
    main()
