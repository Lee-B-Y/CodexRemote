import datetime
import json
from pathlib import Path
import shutil

backup=Path('/var/backups/codex-remote')/('final-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
backup.mkdir(mode=0o700)
readme=Path('/opt/codex-remote/README.md')
root=Path('/AGENTS.md')
statefile=Path('/opt/codex-remote/state.json')
for filename in [readme,root,statefile]: shutil.copy2(filename,backup/(filename.parent.name+'-'+filename.name))
marker='### CodexRemote 最终恢复验收（2026-11-18）'
assert marker not in root.read_text(), 'Final handover already recorded'
text='''

### CodexRemote 最终恢复验收（2026-11-18）

Windows三层恢复已落实：Bridge/SSH子进程由supervisor退避重试；supervisor退出由PowerShell启动器退避重试；整个启动器退出由同一交互任务的每分钟重复触发兜底，正常运行IgnoreNew，不新增任务。系统RestartOnFailure在实测中未按预期触发，因此不单独依赖它。

单实例及遗留进程处理核对可执行路径、完整命令、创建时间；遇到PID复用不会误杀其他程序。只有确认旧supervisor身份且原父进程已退出或PID被更晚进程复用时，才替换孤立进程树。整个启动器故障实测留下旧supervisor/子进程，新触发后正确替换，本次17.81秒恢复；单独supervisor退出本次5.24秒恢复。恢复时长取决于周期触发相位，不保证每次17秒。

独立评审已复核无阻塞项。落盘等待期间再次核对Desktop归属/IPC与活动状态，不确定则暂停。服务端98通过/2跳过、手机167通过、Windows进程身份4通过、总览11通过，类型检查及发布构建通过。失败的首轮恢复证据和修复后结果均保存在Windows源码evidence/。任务定义备份private/tasks-20261118-183856/。默认部署与本次修改均未重启原业务容器或Codex桌面。
'''
for filename in [readme,root]:
    with filename.open('a') as stream: stream.write(text)
state=json.loads(statefile.read_text())
state.update({'verification':{'serverPassed':98,'serverSkipped':2,'mobilePassed':167,
                'windowsIdentityPassed':4,'overviewPassed':11,
                'supervisorRecoverySeconds':5.2385262,'launcherRecoverySeconds':17.8055463},
              'recovery':'child supervisor; supervisor launcher; launcher periodic interactive task',
              'finalBackup':str(backup)})
statefile.write_text(json.dumps(state,indent=2)+'\n')
print(json.dumps({'backup':str(backup),'documented':True}))
