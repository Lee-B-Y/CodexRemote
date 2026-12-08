"""Record this deployment without replacing existing host instructions."""
import datetime
import json
from pathlib import Path
import shutil

stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
backup=Path('/var/backups/codex-remote')/('documentation-'+stamp)
backup.mkdir(mode=0o700)
root=Path('/AGENTS.md')
overview=Path('/opt/server-overview/README.md')
statefile=Path('/opt/codex-remote/state.json')
for filename in [root,overview,statefile]: shutil.copy2(filename,backup/(filename.parent.name+'-'+filename.name))

readme='''# CodexRemote 私人部署（2026-11-18）

手机填写 https://codex.hitlee.de5.net ，Android 已配对独立令牌。
网络：S25 HTTPS/WSS443 → 本机Nginx → 127.0.0.1:18787 → Lee Windows 独立反向SSH → 127.0.0.1:8787 Bridge → Desktop IPC / 辅助App Server。
云端不运行 Codex。电脑必须开机联网、Lee 登录；控制桌面任务还需 Codex 桌面运行。不依赖 V100 或原校园网隧道。

## 资源

- 源码：Windows D:/MayEverying/sub2api/mobile/CodexRemote，分支 lee/windows-aliyun，上游 bbb5daa4a7228d4660ca3471ab88571c879db0ec。
- 完整维护/回退/签名文档：上述源码 docs/LEE-DEPLOYMENT.md。
- 登录任务 Lee-CodexRemote-bridge、Lee-CodexRemote-tunnel；状态、日志、令牌、密钥位于 deploy/windows/private/（仅Lee/SYSTEM）。
- Desktop26.1111.2228.0，资源CLI0.169.0-alpha.11.1，IPC state13；升级须先验证协议再更新版本锁。
- Android dev.codexmobile.remote，0.3.8-lee.2/versionCode1202。自有签名在 deploy/android/private/，不要丢失。
- 专用账号 codex-remote-tunnel：仅公钥及 remote forwarding；PermitListen 127.0.0.1:18787、MaxSessions0，禁止命令/TTY/其他端口。
- SSH配置 /etc/ssh/sshd_config.d/zz-codex-remote.conf；Nginx /etc/nginx/sites-enabled/zz-codex-remote。
- DNSHE A codex.hitlee.de5.net →39.108.229.16，TTL300，无代理，记录ID477175527806793。
- 复用 hitlee-direct-services 根域/通配证书，有效至2027-01-30 17:49:54北京时间；续期 snap.certbot.renew.timer，DNSHE钩子 /opt/certificate-monitor/dnshe_dns_hook.py；到期邮件沿用 certificate-monitor.timer。不要误把未启用的 certbot.timer 当作续期失败。
- /opt/codex-remote/state.json 仅保存部署元数据。

## 状态与权限

/edge-health 反映Nginx；/health 经隧道检查Bridge、辅助App Server、Desktop IPC；/diagnostics 为总览采集的四个布尔值与时间戳，90秒内有效，不含任务/令牌。SSH监听存在不代表完整链路健康。/ws及/api/files/需要独立配对认证。站点首页仅入口说明，不承载会话网页。

总览 https://hitlee.de5.net 继续 Basic 认证，共18项卡片，新增四项Codex状态。collector.py 并行、超时限制，未改现有timer频率。公开 /var/lib/server-overview/codex-health.json 仅白名单，原status.json仍受保护。总览11项测试通过。

## 安全维护

归属/IPC不确定时禁止转交辅助App Server重复启动。提交账本在Windows private/state/submissions.json，重启后相同消息拒绝自动重发；不能为了排错删除账本。只在专用测试会话验收，不操作用户工作聊天。守护进程重启需检查遗留子进程的可执行路径、命令和创建时间；不按PID盲杀。

云端核验：nginx -t、sshd -t；systemctl is-active nginx ssh server-overview.timer snap.certbot.renew.timer certificate-monitor.timer；ss -ltn 'sport = :18787'；curl https://codex.hitlee.de5.net/health。
总览测试：cd /opt/server-overview 后 python3 -m unittest test_collector test_codex_remote -v。

## 验收与边界

已验证手机读取桌面历史、向同一会话发送指令及在指定Windows项目新建会话并回复；审批、中断、子进程恢复、防重复提交、401认证均有本地evidence记录。手机后台返回及Wi-Fi恢复已观察；未发起独立蜂窝网络业务请求。未强制验证Windows锁屏/注销再登录、整机重启及长时手机锁屏。

## 回退

先禁用新增的两个Windows任务；核对专用supervisor的命令和PID后停止其进程树，不要杀所有node/ssh/codex。
初始备份 /var/backups/codex-remote/20261118-173538；总览备份 /var/backups/codex-remote/overview-20261118-174740。
只移走新增Nginx站点并nginx -t/reload，恢复本次总览collector备份并刷新缓存，撤销codex专用SSH配置/账号和该DNS记录。操作SSH先sshd -t，仅reload。保留证书谱系、签名、令牌/账本和原有业务、校园网隧道。
'''
Path('/opt/codex-remote/README.md').write_text(readme)
marker='## 2026-11-18 CodexRemote 手机入口'
assert marker not in root.read_text(), 'Do not duplicate the host handover entry'
with root.open('a') as stream:
    stream.write('''

## 2026-11-18 CodexRemote 手机入口

https://codex.hitlee.de5.net 已部署：S25 → 本机Nginx443 → 云端127.0.0.1:18787 → Lee Windows反向SSH → 127.0.0.1:8787 Bridge → Codex Desktop IPC/辅助App Server。独立SSH账号codex-remote-tunnel，仅回环18787反向转发；禁止远程命令及其他端口。配置zz-codex-remote，DNSHE新增A记录ID477175527806793，未新增公网端口。云端不运行Codex，不依赖V100。

Windows源码D:/MayEverying/sub2api/mobile/CodexRemote；Lee交互登录任务Lee-CodexRemote-bridge/tunnel；Desktop26.1111.2228.0资源CLI0.169.0-alpha.11.1/IPC13，升级先验协议。S25安装0.3.8-lee.2自有签名APK并配对；配对令牌不等于Sub2API Admin Key。private目录、签名和提交账本保留，勿公开或清空。桌面归属不确定禁止辅助AppServer双启动，重启后旧提交不自动重放。

总览新增四项Codex状态，共18卡片，11项策略测试通过；/diagnostics只公开时间戳和布尔值，status.json仍Basic保护。使用原hitlee-direct-services通配证书（2027-01-30 17:49:54北京时间到期），snap.certbot.renew.timer及certificate-monitor.timer负责续期/到期邮件；不是系统默认certbot.timer。

手机查看/同会话追加/指定Windows项目新建均已验收，审批、中断、401认证和子进程故障恢复、防重放已验证。未强制验证Windows锁屏/注销重登、整机重启和长时手机锁屏。维护/回退见/opt/codex-remote/README.md及Windows源码docs/LEE-DEPLOYMENT.md，状态/opt/codex-remote/state.json。初始备份/var/backups/codex-remote/20261118-173538，总览备份/var/backups/codex-remote/overview-20261118-174740。现有Sub2API、校园网隧道及业务容器不在此服务的回退范围内。
''')
with overview.open('a') as stream:
    stream.write('''

## 2026-11-18 CodexRemote 状态

现有14卡片加SSH入口、Bridge、辅助AppServer、DesktopIPC四项，共18项。只读采集并行，探测超时有限；/var/lib/server-overview/codex-health.json仅公开时间戳及布尔值，原status.json和页面仍Basic保护。SSH监听存在不代表业务端到端健康。新增test_codex_remote.py，合计11项测试通过。备份/var/backups/codex-remote/overview-20261118-174740。Codex服务完整说明/opt/codex-remote/README.md；停止该服务时同步回退四项卡片。
''')
state=json.loads(statefile.read_text())
state.update({'androidVersion':'0.3.8-lee.2','desktopVersion':'26.1111.2228.0',
              'desktopCliVersion':'0.169.0-alpha.11.1','desktopStateVersion':13,
              'overviewCards':18,'renewalTimer':'snap.certbot.renew.timer',
              'readme':'/opt/codex-remote/README.md','documentationBackup':str(backup)})
statefile.write_text(json.dumps(state,indent=2)+'\n')
print(json.dumps({'documentationBackup':str(backup),'readme':'/opt/codex-remote/README.md'}))
