# 安卓草稿与临时聊天

## 草稿

草稿保存在安卓本机 IndexedDB，包含文本、发送方式和附件的真实 Blob 内容。设备配置 ID、凭据版本、服务器地址及实际聊天 ID 共同隔离草稿；键中不含配对令牌。返回列表、切换聊天、进入后台及退出时保存，重进同一聊天恢复。离线也可编辑；本地读取未完成或存储失败时显示状态，避免覆盖旧内容。

发送前先持久记录本次请求及输入版本，收到对应主机的执行或排队回执才清除已发送版本。等待期间的新输入保留。断线或结果不明确时不自动重发，用户先核对真实主机历史，再选择已收到或允许手动重试。主机侧 submissions.json 与队列账本继续防重复提交，不可删除或用备份覆盖。

超过七天未实际查看的本机草稿和附件清理；刚好七天保留，后台消息不会续期。结果未知的发送可保留不含正文和附件的身份记录。这里不会删除电脑上的聊天。

## 主会话与临时聊天

目录保持 Desktop 项目和“最近”的结构。明确附属于主会话的临时聊天进入主会话下拉菜单；未取得父关联的临时聊天保留在“待关联”入口。普通 fork 与 Subagent 不凭标题或目录猜测归属，Guardian review 继续隐藏。

聊天页可切换主会话和已有临时聊天。**当前 Desktop 26.1111.9664.0 / CLI 0.169.1 下，手机新建临时聊天尚不可用，按钮保持禁用；请先在电脑端创建。** 不会修改数据库迁移历史，也不会为了创建侧聊释放或中断父会话的 writer。

初始实现使用短生命周期 App Server 执行正式 attached fork 和角色边界注入，确认进程退出及指令落盘后交给 Desktop。已在未被 Desktop 持有 writer 的测试父会话验证持久关联、角色指令和接管。但真实 Desktop-owned 父会话的 attached fork 在创建子会话前必须锁父 writer，外部 helper 会收到 -32600 active writer；改用 path 仍会解析回同一父 ID。当前 named-pipe follower 清单没有创建或通用 App Server 转发入口，因此此路径不能作为已完成的手机创建功能发布，也不能用复制 rollout、篡改关联或关闭父任务替代。

客户端先保存创建标识，主机在独立 sidechat-creations.json 中保存创建阶段、实际子 ID 和安全基线。结果未知以同一标识恢复，不盲目重新 fork 或注入。账本损坏时拒绝失去去重保护，不能通过删除账本“修复”。

## 可选共享 App Server

当前 Desktop 的正式 `CODEX_APP_SERVER_WS_URL` 环境变量允许桌面连接本机 WebSocket App Server。可选方案由独立隐藏任务在 `127.0.0.1:8788` 启动当前 Appx 随附 CLI，使用同一 `CODEX_HOME`；Desktop 与 Bridge 连接这一进程。Bridge 重连或停止只关闭自己的 WebSocket，不持有或终止共享进程。公网仍沿用现有 HTTPS、令牌隔离和反向 SSH，不新增公网端口。

正式接入前必须由用户关闭 Desktop，再执行 [Windows 迁移工具说明](../deploy/windows/SHARED-APP-SERVER.md) 的 Prepare/Activate 步骤。工具不改 User/System 环境变量，只为新开的 Desktop 进程设置连接地址；以后打开 Desktop 应使用同一工具的 Launch 入口，普通开始菜单不会自动选择共享模式。Rollback 恢复原连接设置，保留实时提交及队列账本。

已使用当前 CLI 0.169.1、隔离 CODEX_HOME 和实际 `AppServerBridge` 验证：客户端 A 持有父会话时，客户端 B 正式创建附属子会话并持久保存准确的 developer 指令与用户边界；B 断开后 A 仍可读取父会话；B 重连后同一创建标识返回同一子会话，总共一次 fork、一次 inject，没有运行模型。证据 `evidence/sidechat-shared-ws-ce6586f1-a1dd-4aab-be04-51a0408f45c8/report.json`。

**以上是协议隔离验证，不是当前 Desktop 已切换的证明。** 正式环境仍用原 stdio 模式，创建按钮保持禁用。切换后还需验证 Desktop 历史、模型、审批及桌面工具；官方 `userVerification/enroll|delete|verify` 的原生系统 worker 仅支持 local stdio/in-process，WebSocket 客户端需另行提供 device authenticator，这一少见流程不能承诺同等支持。当前工作聊天不会用于创建或发送测试指令。

共享模式在 fork 前确认父会话已载入同一服务器，恢复未完成创建时还须确认子会话空闲且没有独立轮次。结果不明的注入只凭准确的落盘证据恢复，不重复注入。若日常依赖完整原生验证能力，应先完成兼容验收，或另行实现保留 stdio 语义的透明代理与 owner RPC 转发。

## 维护与验收

此次协议验证使用独立测试父会话 `01a1f810-35c2-7f52-a25c-2185875bec4b`，禁止改用当前工作聊天。`scripts/probe-native-sidechat.mts create` 和各验收脚本的 create 阶段只能执行一次，后续检查既有 evidence 记录；不可重复发送模型任务。注入项是隐藏的上下文记录，不一定出现在用户消息投影中，持久性验证只读核对已确认子 ID 对应的准确 rollout。

升级前备份构建文件与账本快照，维护只使用 `scripts/restart-owned-supervisors.ps1 -Role bridge` 重启专用 Bridge。保持实时账本和独立隧道运行。新增的源码 dist 文件必须一并进入新 Windows 接入包；云端仍按已有独立令牌路由，无需更改 DNS、端口或 Nginx。

安卓使用原签名并递增至 `0.3.8-lee.7 / 1207`，沿用独立静态更新入口。浏览器验证不代表物理安卓的软键盘、锁屏或杀进程验收；S25 暂未连接，发布后须通过应用内更新或下载页覆盖安装。

最终源码验证：手机 329 项、服务端 206 项通过（另 2 项跳过），协议、服务端和手机类型检查通过。真实浏览器 50 项覆盖正文及附件字节恢复、完整浏览器重启、设备隔离、发送结果未知、七天过期及异步读取竞态。公网生产验证与可选共享迁移准备记录另列于 `docs/LEE-DEPLOYMENT.md`。

本机已在 18:29 完成 Prepare，备份位于 `deploy/windows/private/shared-app-server-plans/20261120-182921-73065767d3d840f3a691c60f66e608eb`。实际 Activate dry-run 因当前 ChatGPT.exe 正在运行而拒绝；设置、任务及 User/System 环境与原值逐项一致。27 项 Windows 测试和独立审查通过，含中途退出后的幂等回退和进程身份保护。

本机操作入口均在 `artifacts/windows/`：`activate-shared-codex-20261120.cmd` 在用户退出 Codex 后启用并重开桌面；之后使用 `launch-shared-codex-20261120.cmd` 打开；回退时先退出桌面，再运行 `rollback-shared-codex-20261120.cmd`。这些脚本绑定上述私有方案，没有执行过，不进入公开接入包。首次激活后需继续验收，再更新云端 sharedAppServerActivated 状态，不能只凭进程启动认定全部功能兼容。
