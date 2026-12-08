"""Record the Windows Desktop build guard repair; no cloud service changes."""
import datetime
import json
from pathlib import Path
import shutil

root=Path('/opt/codex-remote')
marker='## CodexRemote Desktop升级兼容策略（2026-11-20）'
files=[root/'README.md',Path('/AGENTS.md'),root/'state.json',root/'shared-domain-windows.md']
if marker in files[0].read_text() and marker in files[1].read_text():
    print(json.dumps({'alreadyRecorded':True}))
else:
    backup=Path('/var/backups/codex-remote')/('desktop-compat-docs-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
    backup.mkdir(mode=0o700)
    for item in files:shutil.copy2(item,backup/item.name)
    note='''
## CodexRemote Desktop升级兼容策略（2026-11-20）

本段优先于下方旧版锁定说明。用户明确要求放宽精确Desktop构建号保护。新版Desktop26.1111.9664.0/CLI0.169.1曾被旧supervisor与26.1111.2228.0的精确比较阻断，日志最早北京时间08:34:42出现，Bridge8787未监听；隧道和云端入口仍在。现在版本差异只记录提示，testedDesktopVersion为历史验证基线，不是运行白名单，不要恢复精确构建号启动锁。

仍从当前用户Appx定位真实资源CLI，缺失/无效元数据拒绝启动；实际IPC消息版本、会话归属/活动状态、未知投递及持久去重保护保留。协议不兼容时暂停受影响控制，禁止回退另一App Server重复执行。新Windows prepare/import/任务安装同步放宽；PS5.1嵌套Appx查询用EncodedCommand避免引号丢失。

只维护重启Windows专用Bridge，15:49:23本机监听恢复；新CLI初始化、IPC ready、公网WSS、310条会话列表和专用历史读取均成功。Windows工具14项及IPC/归属29项测试通过，总览18卡片和其他站点正常。无需安卓更新，没有修改云端路由/令牌或重启其他业务；S25未做USB界面点击验收。

Windows源码/原设置备份deploy/windows/private/desktop-compat-20261120-154749/。新接入包artifacts/windows/codexremote-windows-host-20261120T075344377-83194d.zip，SHA256 8df2690c2dfa4ae5478654b3616845b35773edaf10319f0681ce806f145e3a62；它取代11月19日带严格锁的接入包，旧包仅保留归档。安卓已发布版仍lee.6，最近确认安装仍lee.4。完整说明Windows源码docs/LEE-DEPLOYMENT.md及本机shared-domain-windows.md。

'''
    for item in files[:2]:
        old=item.read_text()
        first,separator,rest=old.partition('\n')
        item.write_text(first+'\n'+note+separator+rest)
    state=json.loads(files[2].read_text())
    state.update(desktopVersion='26.1111.9664.0',desktopCliVersion='0.169.1',
                 desktopCompatibilityPolicy='package build warning; runtime IPC protocol and ownership checks',
                 desktopCompatibilityBackup=str(backup),
                 desktopCompatibilityUpdatedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                 windowsHostKitSha256='8df2690c2dfa4ae5478654b3616845b35773edaf10319f0681ce806f145e3a62',
                 windowsHostKit='codexremote-windows-host-20261120T075344377-83194d.zip')
    files[2].write_text(json.dumps(state,ensure_ascii=False,indent=2)+'\n')
    shutil.copyfile('/tmp/codex-shared-20261120/shared-domain-windows.md',files[3])
    print(json.dumps({'recorded':True,'backup':str(backup)}))
