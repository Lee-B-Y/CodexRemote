# Lee 的 CodexRemote 部署

先阅读 `docs/LEE-DEPLOYMENT.md`。本目录是已部署源码，分支 `lee/windows-aliyun`，上游固定于 `bbb5daa4a7228d4660ca3471ab88571c879db0ec`。

- 本机 Antigravity 使用 `codex-desktop` stdio MCP，启动 `apps/server/dist/codex-mcp.js` 并连接同一个共享 App Server。安装、回退和工具见 [Antigravity MCP](docs/antigravity-mcp.md)。测试请继续使用独立会话。

- 2026-12-15 本机已使用共享 App Server，优先于下方早期记录。启动器按当前用户 Appx 版本校验并复制配套执行文件，8788 的预期进程路径为 `deploy/windows/private/desktop-runtime/<版本号>/app/resources/codex.exe`。首次切换等待桌面退出且会话空闲，或下次登录启动。检查实际进程与 `private/appserver.child.json`，不要按旧 WindowsApps 路径判定归属。请保留运行中版本的目录。

- 2026-11-22，Desktop 26.1117.4957.0 的旧 `codex-ipc` 仍无法连接。公网历史读取已复核通过。手机发送的共享 App Server 方案已准备，尚待退出桌面后启用。使用 `artifacts/windows/activate-codexremote-20261122.cmd` 启用，然后点击原 ChatGPT 图标。同目录 `launch-codexremote-20261122.cmd` 可显式启动，`rollback-codexremote-20261122.cmd` 可回退。隔离联调验证了断线重连和 Bridge 重启后同一指令只执行一次。实际图标启动、手机发送、桌面同步和工具仍待验收。详见 `deploy/windows/SHARED-APP-SERVER.md`。

- 2026-11-20已发布lee.7/1207（原签名），加入按设备/凭据/真实聊天ID隔离的文字和Blob草稿、回执后CAS清理、未知不自动重发、七天查看清理及已有临时聊天主菜单分组。S25最近实装仍lee.4，未连接手机，不能把发布当作实装。详见docs/drafts-sidechats.md。当前stdio生产入口不支持手机创建侧聊：Desktop-owned父会话有writer锁，helper正式attach fork会-32600，不能关闭父writer或复制rollout绕过。可选共享AppServer代码、迁移工具及本机Prepare已完成，但未激活；使用artifacts/windows/activate-shared-codex-20261120.cmd显式启用，须用户先退出Desktop。激活后使用launch-shared-codex-20261120.cmd启动，普通开始菜单不继承进程环境。真实桌面模型/审批/工具及手机创建仍待切换后验收，未经用户退出Desktop不要代关当前桌面。

- Windows Bridge 与反向隧道通过 Lee 的交互登录任务运行。云端只提供 HTTPS 转发和只读状态，不运行 Codex。
- 共享域名现按每台 Windows 独立令牌路由；云端注册表 `/etc/codex-remote/hosts.json` 为 root0600，生成 `/etc/nginx/conf.d/codex-remote-routing.conf`。未知/混合凭据拒绝访问，不能回退到 Lee 电脑。Lee 保留原令牌/18787/账号/任务。新电脑接入工具及受限 SSH 注册见 `docs/shared-domain-windows.md`、`docs/shared-domain-cloud.md`；未提供第二台电脑连接信息，不能声称实机接入完成。
- `/health`、`/diagnostics` 现在须携带目标电脑 Bearer 令牌；`/edge-health`、根说明页及安卓静态更新仍匿名。总览四项 Codex 卡片仅监测 Lee 主电脑，不代表所有已注册电脑。发布 APK 为 lee.7/1207，S25 最近确认安装仍为 lee.4。
- 两个任务使用 `wscript.exe → launch-hidden.vbs → launch.ps1` 无窗口运行；不要恢复为直接打开 PowerShell。后台启动及任务备份见 `docs/windows-hidden-launcher.md`。
- 维护重启必须使用修正后的 `scripts/restart-owned-supervisors.ps1`（可先 `-InspectOnly`）；核验后从PowerShell启动器清理完整专用树。仅杀Node再停止任务可能遗留重试启动器，导致每分钟重复PowerShell闪窗；GUI入口已有创建前去重检查，勿移除。
- 手机项目来自桌面显式项目元数据，只读 `.codex-global-state.json`；不可按 cwd 自动创建项目或写回该文件。隐藏 Guardian review 不等于停用审批。
- 会话排序使用最后用户提问时间 lastPromptAt，不使用助手/工具更新时刻；Desktop recency 只读。安卓本地消息及分页缓存超过7天未查看才过期，后台收取不能续期，不删除 Desktop 会话。
- 多设备昵称/入口元数据与令牌分开保存；每台令牌保留 Keystore 独立键。切换须卸载旧 runtime、停止旧后台、同步激活凭据后再连接；通知必须校验设备 scope。默认目录留空时使用目标电脑 Documents/Codex 的 projectless 目录。
- Android 独立更新由阿里云 `/updates/android/` 静态提供，不依赖 Bridge。维护步骤见 `docs/android-updates.md`；只发布原签名、递增版本 APK，禁止上传私钥/配对信息，保留不可变旧 APK。
- 当前工作聊天不得用作协议测试。专用测试会话、证据文件和安全重跑方法见部署文档；不要重复执行一次性 submit/baseline 阶段。
- 桌面 IPC 的归属或状态不确定时停止控制，禁止回退到辅助 App Server 启动同一任务。2026-11-20按用户要求取消精确Desktop构建号启动锁；版本变化仅提示，testedDesktopVersion仅为历史验证基线，不要改回硬阻断。继续使用当前用户Appx自带CLI、实际IPC消息版本/归属和未知投递保护。当前Desktop26.1111.9664.0、CLI0.169.1已通过连接/列表/历史复核；后续真实协议变化需适配，不能删除这些协议检查。
- Windows 手机新会话由独立短生命周期 App Server 创建；正式命名接口先持久化空历史，确认创建进程退出后再通过 `codex://threads/<id>` 交给 Desktop。不要用共享辅助进程创建后仅 unsubscribe：当前 CLI 仍可能保留 writer 锁。`codex-mobile-remote-desktop` 来源标记要求 Desktop 归属，接管失败不得辅助执行。订阅广播只响应首次发现，避免多个 Bridge 相互回显。
- `deploy/windows/private/`、`deploy/android/private/`、`evidence/` 与 APK 为本地忽略内容。保留签名密钥、配对令牌、提交账本，不提交公开仓库。不要因清理日志而删除防重复提交账本。
- 阿里云是私人服务器，任务范围内可自行 root 检查及维护；V100 是公用服务器，任何 root 操作由用户执行。本部署不依赖 V100 或校园网隧道。
- 修改云端配置须先备份、校验并仅 reload 必要服务；同步 `/opt/codex-remote/README.md` 和 `/AGENTS.md`。不要重启现有业务容器或改其认证。

最终交付前执行与变更相关的测试，核对实际 APK、任务及公网状态；未执行的锁屏、登录恢复等场景明确标注。
