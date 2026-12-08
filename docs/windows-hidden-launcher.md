# Windows 后台启动入口

2026-11-18 21:04（北京时间），已将 `Lee-CodexRemote-bridge`、`Lee-CodexRemote-tunnel` 的启动动作改为系统自带的 `wscript.exe`：

```text
wscript.exe //B //Nologo "<项目>\deploy\windows\launch-hidden.vbs" bridge
wscript.exe //B //Nologo "<项目>\deploy\windows\launch-hidden.vbs" tunnel
```

原来的动作直接启动 `powershell.exe -WindowStyle Hidden`。现场 `EnumWindows` 检查发现两个 PowerShell PID 35728、25208 仍有可见顶层窗口；关闭窗口后，每分钟恢复触发会再次启动它们。任务设置中的 Hidden 也没有消除这些窗口。

`launch-hidden.vbs` 是 GUI 进程的入口，通过 `WScript.Shell.Run(command, 0, True)` 隐藏启动并等待现有 `launch.ps1`，然后传递其退出码。进程链为 `wscript → PowerShell → Node supervisor → Bridge/SSH`。PowerShell 的重试、supervisor 的父进程身份检查、单实例锁、子进程恢复、版本锁、密钥、账本和日志轮转继续由已有代码负责。没有修改 Windows Script Host 的安全策略；若其不可用或被策略禁用，安装/更新脚本会报错停止。

`install-tasks.ps1` 对新安装使用此入口。已有部署使用 `scripts/update-hidden-task-actions.ps1`：它先验证两个原动作及 Lee Interactive/Limited 身份，备份两份完整 XML，仅更新 Actions，并对比其他 XML 内容未变。该脚本本身不重启任务。2026-11-18 的备份目录是：

```text
deploy/windows/private/tasks-hidden-20261118-210327/
```

登录触发、每分钟触发、IgnoreNew、Interactive/Limited 和其他任务设置均已保留。使用 `scripts/restart-owned-supervisors.ps1` 应用动作。2026-11-19 已修正该脚本：先核验 supervisor 的完整命令和创建时间，再核验其 PowerShell 启动器父进程，从该启动器终止完整专用树，最后停止并重新启动对应任务。不要仅终止内层 Node 后停止任务，也不要仅终止外层 GUI 宿主并假定所有子进程已退出。

## 2026-11-19 重复启动与闪窗修复

只读观察在11:12:59捕获每分钟重新创建的 Bridge `wscript → powershell -File launch.ps1 -Role bridge`。原 Bridge PowerShell PID12476仍存活，但其父 wscript PID10872已不存在；计划任务处于Ready并返回1，旧Bridge服务仍正常。根因是维护重启只杀内层supervisor，随后Stop-ScheduledTask结束GUI宿主，外层重试PowerShell可能继续存活。新任务重复启动PowerShell，入口已带Hidden参数仍不能以此保证没有短暂窗口。

修复包括两层：维护脚本把完整已验证的PowerShell启动树纳入清理；GUI包装器在创建PowerShell前只读检查同可执行文件、同完整规范化命令的启动器，存在则返回0，不再创建第二个控制台进程。WMI检查失败返回70，禁止盲目启动。新增`-InspectOnly`可先审阅重启范围，不更改进程或任务。

```powershell
& .\scripts\restart-owned-supervisors.ps1 -Role bridge -InspectOnly
& .\scripts\restart-owned-supervisors.ps1 -Role bridge
& .\scripts\validate-hidden-launcher.ps1 -Live -ObserveSeconds 58
```

备份在 `deploy/windows/private/flash-repair-20261119-111537/`，含修改前启动/重启脚本、两个任务XML和进程快照。只重启Bridge角色，隧道及其SSH PID21220保留。11:20新链恢复为 wscript9340 → PowerShell23988 → supervisor11896 → Bridge31460，本地health的ok/desktopIpcReady为true，初次生产可见窗口枚举为0。隔离fixture先观察到旧代码重复启动的失败，再验证新版重复入口返回0、原有子进程PID保持、退出码23透传、非法角色64及可见窗口0。持续观察结果保存到 `evidence/flash-repair-observe-*.json`。

修复后两段各58秒观察均为额外启动器0、可见窗口0；第二段跨过11:23:58的每分钟触发，结束于11:24:08，两个任务均为Running，Bridge完整链PID保持。公网WSS的合法认证、292条列表及既有独立会话历史通过，无令牌/错误令牌/错误Origin仍为401。未执行注销、整机重启或强制终止生产GUI宿主的附加测试。

## 验证

```powershell
# 不接触生产角色：在 evidence 下运行短生命周期 fixture。
& .\scripts\validate-hidden-launcher.ps1
# 只读：枚举本部署进程及后代的可见顶层窗口。
& .\scripts\validate-hidden-launcher.ps1 -Live
# 只读公网 WSS：认证、列表和已有独立测试会话历史。
& 'D:\Program_software\nodejs\node.exe' .\scripts\validate-remote.mjs
```

fixture 实测角色参数传递正确，GUI 宿主等待 PowerShell，子进程退出码 23 传回宿主，非法角色退出码 64，没有可见窗口。生产重启后，两个角色各有一条宿主/PowerShell/supervisor 链，整棵树可见窗口数为 0；本地及公网 `/health` 的 `ok`、`desktopIpcReady` 为 true。公网 WSS 合法认证、列表和独立测试历史通过；无令牌、错误令牌、错误来源均返回 401。

证据位于 `evidence/hidden-launcher-before.json`、`evidence/hidden-launcher-after.json`、`evidence/hidden-launcher-test-*/result.json` 和 `evidence/remote-validation.json`。生产窗口检查在修改前失败、重启后通过。未重新验证锁屏、注销/登录或整机重启。
