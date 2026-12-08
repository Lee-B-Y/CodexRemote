"""Record the verified lee.3 application update; do not change service configuration."""
import datetime
import json
from pathlib import Path
import shutil

readme = Path('/opt/codex-remote/README.md')
agents = Path('/AGENTS.md')
statefile = Path('/opt/codex-remote/state.json')
marker = '### CodexRemote lee.3 项目、问答与无窗口启动（2026-11-18）'
assert marker not in agents.read_text(), 'Update is already recorded; inspect before repeating'
backup = Path('/var/backups/codex-remote') / ('mobile-lee3-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
backup.mkdir(mode=0o700)
for filename in [readme, agents, statefile]:
    shutil.copy2(filename, backup / (filename.parent.name + '-' + filename.name))

text = '''

### CodexRemote lee.3 项目、问答与无窗口启动（2026-11-18）

S25 已覆盖安装 dev.codexmobile.remote 0.3.8-lee.3/versionCode1203，原签名、配对和本地缓存保留。首页读取 Desktop 显式项目名称、顺序和会话归属，项目默认五条可展开，最近包含全部普通主会话；不按 cwd 创建项目，不写回桌面 global-state。连接、返回首页及前台首页每30秒刷新项目。Guardian review 只在手机界面/完成通知隐藏，正常审批及普通协作子代理继续保留。

历史问答封装显示问题/答案卡片，旧缓存同时迁移。待答卡支持异步 agentMessage.questions 及原生 item/tool/requestUserInput，手机回答回到原始 owner。投递前重新校验归属和待答身份；native ID 含 turnId，过期卡片不可回答后续复用RPC ID的请求。结果未知不自动重发，去重账本继续保留，不清空 private/state/submissions.json。

Windows 两个 Lee 任务改用 wscript.exe //B //Nologo → deploy/windows/launch-hidden.vbs → launch.ps1 隐藏启动，保留登录/每分钟触发、IgnoreNew 和原退避恢复。现场检查两条专用进程链无可见窗口、无重复进程。原直接 PowerShell 动作会出现窗口，关闭后被恢复触发再次拉起。动作备份 private/tasks-hidden-20261118-210327/；维护说明 docs/windows-hidden-launcher.md。只更新 Bridge 可用 scripts/restart-owned-supervisors.ps1 -Role bridge；先验证进程归属再停止专用树。

本次只切换专用 Bridge，已有隧道、Nginx、DNS、证书和其他业务配置继续使用原配置。独立会话完成手机选择回答、桌面收到并继续回复的实际验收；源码回归、类型检查和签名构建通过。证据在 Windows 源码 evidence/mobile-questions-validation.json、phone-lee3-*.png；完整部署说明 docs/LEE-DEPLOYMENT.md。原 lee.2 APK 保留，切换前配置/账本快照 private/upgrade-lee3-20261118-212929/；不要用旧账本覆盖当前账本。
'''
readme.write_text(readme.read_text().replace('0.3.8-lee.2/versionCode1202', '0.3.8-lee.3/versionCode1203') + text)
with agents.open('a') as stream:
    stream.write(text)
state = json.loads(statefile.read_text())
state.update({'androidVersion': '0.3.8-lee.3', 'androidVersionCode': 1203,
              'mobileFeatures': ['desktop-projects-and-recent', 'guardian-hidden', 'structured-questions-and-answers'],
              'windowsLauncher': 'wscript.exe -> launch-hidden.vbs -> hidden PowerShell -> supervisor',
              'mobileUpdateBackup': str(backup), 'mobileUpdatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()})
statefile.write_text(json.dumps(state, indent=2) + '\n')
print(json.dumps({'backup': str(backup), 'documented': True}))
