"""Record the already verified shared entry and Android release, preserving prior notes."""
import datetime
import json
from pathlib import Path
import shutil

directory = Path('/opt/codex-remote')
files = [directory / 'README.md', Path('/AGENTS.md'), directory / 'state.json']
marker = '## CodexRemote 共享域名当前状态（2026-11-19）'
assert Path('/etc/codex-remote/hosts.json').exists(), 'Activate routing before recording deployment'
manifest = json.loads((directory / 'updates/android/latest.json').read_text())
assert manifest['versionCode'] == 1206
if marker in files[0].read_text() and marker in files[1].read_text():
    print(json.dumps({'alreadyRecorded': True}))
else:
    backup = Path('/var/backups/codex-remote') / ('shared-domain-docs-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    backup.mkdir(mode=0o700)
    for item in files:
        shutil.copy2(item, backup / item.name)
    block = '''
## CodexRemote 共享域名当前状态（2026-11-19）

本段优先于后面的单电脑和旧安卓版本记录。https://codex.hitlee.de5.net 已按每台 Windows 的独立令牌选择目标；云端不运行 Codex。Lee 原令牌、专用 SSH 账号、回环18787和两个隐藏交互任务保留。新电脑由接入工具在其本机生成令牌与 Ed25519 私钥，云端注册分配 cmr-<id> 专用账号和127.0.0.1:18788..18999独占端口。按用户确认，权限以Windows主机划分，不做同一电脑内多安卓用户权限层。

注册工具 /opt/codex-remote/shared_hosts.py（root0700）；注册表 /etc/codex-remote/hosts.json（目录0700/文件0600）；生成路由 /etc/nginx/conf.d/codex-remote-routing.conf（root0600）。凭据从stdin传入，不放URL/命令行。原站点 /etc/nginx/sites-enabled/zz-codex-remote。新 SSH key 必须在配置校验、有效sshd限制核验与reload完成后才发布。新增主机注册失败会撤访问、恢复配置；撤权失败保留受限SSH配置并明确报回滚未完成。切勿手工放宽新账号权限。

/ws 使用 codex-mobile-v1 加 token.<base64url(UTF8令牌)> 协议；/api/files/、/health、/diagnostics 使用目标电脑 Bearer。缺失、未知、重复或混合凭据拒绝，没有默认主机；离线不回退其他电脑。/diagnostics现转发所选主机实时/health，不再返回Lee缓存。/edge-health、根说明页和/updates/android/仍匿名。总览四项Codex卡片仍只监测Lee电脑，不能代表全部注册电脑。

Android已发布0.3.8-lee.6/versionCode1206，原Lee签名。独立更新页 https://codex.hitlee.de5.net/updates/android/；SHA256 56dd15447713c629db218e68de0aa4d67d69f437008ca57b367be41b089110f1（4307378字节）。最近确认S25安装仍为lee.4；没有USB条件，未实装lee.6。新版诊断按目标令牌获取状态，旧版匿名健康探测会401，可先用静态更新页升级。

实际云端隔离Nginx与两个临时后端41项检查通过，含WSS/文件/跨域/无效及重复令牌/离线隔离/公共更新。正式入口认证、会话列表和独立测试历史正常；总览18卡片及其他站点正常。Cloud工具24项、Windows工具14项、安卓277项测试通过，服务端166通过/2跳过；独立审查通过。第二台Windows尚无远程连接信息，工具已完成，不能声称其已接入。

激活前备份 /var/backups/codex-remote/shared-hosts-20261119-134810-009874；本次只reload Nginx，没有重启Windows Bridge/隧道或其他业务。完整接入与回退说明 /opt/codex-remote/shared-domain-cloud.md、shared-domain-windows.md；Windows源码 docs/LEE-DEPLOYMENT.md，工具包 artifacts/windows/codexremote-windows-host-20261119T054918805-a50e7b.zip。不要用旧提交或队列账本覆盖实时文件。停用主机在私有注册表设enabled=false后执行activate --apply；仍保留身份/端口，SSH凭据彻底撤销须另行维护。

'''
    for item in files[:2]:
        old = item.read_text()
        if marker not in old:
            first, separator, rest = old.partition('\n')
            item.write_text(first + '\n' + block + separator + rest)
    state = json.loads(files[2].read_text())
    state.update({
        'androidVersion': manifest['versionName'], 'androidVersionCode': manifest['versionCode'],
        'androidPublishedVersion': manifest['versionName'], 'androidPublishedVersionCode': manifest['versionCode'],
        'androidApkSha256': manifest['sha256'], 'sharedDomainEnabled': True,
        'sharedDomainRegistry': '/etc/codex-remote/hosts.json',
        'sharedDomainMap': '/etc/nginx/conf.d/codex-remote-routing.conf',
        'sharedDomainTool': '/opt/codex-remote/shared_hosts.py',
        'sharedDomainBackup': '/var/backups/codex-remote/shared-hosts-20261119-134810-009874',
        'sharedDomainDocumentationBackup': str(backup),
        'sharedDomainUpdatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'secondWindowsConnected': False, 'overviewCodexScope': 'lee-main',
        'windowsHostKitSha256': '2cea5e9e0dec9c57d9d27e03425cf0e75d595d12e3e4385823f6328105167f33',
        'sharedDomainVerification': {'cloudUnitPassed': 24, 'windowsToolsPassed': 14,
            'nginxIsolationPassed': 41, 'mobilePassed': 277, 'serverPassed': 166, 'serverSkipped': 2}
    })
    if 'shared-domain-per-windows-token' not in state['mobileFeatures']:
        state['mobileFeatures'].append('shared-domain-per-windows-token')
    files[2].write_text(json.dumps(state, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'recorded': True, 'backup': str(backup)}, ensure_ascii=False))
