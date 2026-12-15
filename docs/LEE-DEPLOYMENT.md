# Lee 的 CodexRemote 部署与维护

2026-12-15 更新。当前使用普通桌面入口和共享 App Server。桌面升级后，WindowsApps 旧版本的路径消失，后台尝试启动旧版工具时失败。启动器改为按 Appx 版本在私有目录保存同一套 CLI 和执行工具。实际切换由维护任务在桌面退出、共享会话空闲后执行，或在下次登录启动。验证时确认 8788 的进程路径位于 `private/desktop-runtime`，并在独立会话调用工具。详见[维护说明](shared-domain-windows.md#后台维护)。下方日期较早的记录仅供追溯。

2026-11-22 当前状态。lee.7/1207 已发布，最近确认安装为 lee.4。Desktop 26.1117.4957.0 的旧命名管道不可用，公网可以读取已保存历史。Windows 已准备支持原 ChatGPT 图标的共享 App Server 迁移，生产仍使用 stdio，手机发送有待启用和实机验收。手机自动排队和新建临时聊天在共享直接控制模式中仍不可用。详见 [共享模式迁移](../deploy/windows/SHARED-APP-SERVER.md)。

启用前等活动任务结束并退出 Desktop。运行 `artifacts/windows/activate-codexremote-20261122.cmd`，成功后点击原 ChatGPT 图标。启动备用入口为 `launch-codexremote-20261122.cmd`，回退入口为 `rollback-codexremote-20261122.cmd`。两者与启用入口绑定同一份私有方案。回退也需要先退出 Desktop。

11 月 22 日验证使用随附 CLI 0.171.0-alpha.13 和本地测试模型。模拟手机在模型处理期间断线，再以相同消息标识连接，收到原回执。第二个 App Server 客户端收到 turn 开始和完成通知，历史只有一轮和一条测试指令。重启 Bridge 后同一标识被持久账本拒绝。模型只调用一次。证据在 `evidence/shared-direct-isolated-1cfe5e2a-b6dd-4088-9b03-703eb89a159d/report.json`。服务端 208 项通过、2 项跳过，Windows 30 项通过。公网读取独立测试会话 13 轮成功。当前桌面运行时激活预检正确停止。ADB 未检测到安卓设备。

部署日期：2026-11-18。源码目录 `D:\MayEverying\sub2api\mobile\CodexRemote`；分支 `lee/windows-aliyun`；上游提交 `bbb5daa4a7228d4660ca3471ab88571c879db0ec`。自有修改尚未推送远端。

## 入口与结构

手机服务器地址为 `https://codex.hitlee.de5.net`，每台 Windows 使用独立配对令牌，由令牌选择目标电脑。此地址的网页仅显示入口说明；会话界面使用 Android App。

```text
Android CodexRemote → HTTPS/WSS 443 → 阿里云 Nginx（按令牌）
  → Lee：127.0.0.1:18787 → 原独立 SSH 隧道
  → 新电脑：127.0.0.1:18788..18999 → 各自受限 SSH 隧道
  → 对应 Windows 127.0.0.1:8787 Bridge
  → Desktop IPC / 辅助 App Server
```

电脑需要开机联网；桌面会话控制还需要 Lee 保持登录、Codex 桌面运行。普通 Windows 锁屏与退出登录不同；本次没有强制锁定电脑验证。电脑睡眠、关机或 Lee 注销期间入口会显示上游不可达。

不依赖 V100、校园网 `43550/43551/43560` 或 Cloudflare。现有 Sub2API 的地址、认证与配置未变。手机没有 Sub2API Admin Key。

| 部分 | 已部署内容 |
| --- | --- |
| Desktop | `26.1111.9664.0`，CLI `0.169.1`（2026-11-20复核） |
| CLI | 当前 Appx 的 `app\resources\codex.exe`，不回退 PATH |
| CODEX_HOME | `C:\Users\Lee\.codex` |
| IPC | `\\.\pipe\codex-ipc`；state v13，start v2，interrupt v4 |
| Android | 已发布 `dev.codexmobile.remote`，`0.3.8-lee.6`/1206；S25 最近确认安装为 lee.4/1204 |
| Windows 任务 | `Lee-CodexRemote-bridge`、`Lee-CodexRemote-tunnel`，Lee 登录触发，Limited/Interactive |
| DNS | DNSHE A：`codex.hitlee.de5.net → 39.108.229.16`，TTL 300，关闭代理；记录 ID `477175527806793` |
| 云端用户 | `codex-remote-tunnel`，仅密钥认证及回环 18787 反向转发，拒绝命令/PTY/其他端口 |
| 云端配置 | 原站点/SSH 配置保留；新增 `/etc/codex-remote/hosts.json`、`/etc/nginx/conf.d/codex-remote-routing.conf` |

## 证书与监控

复用 `hitlee-direct-services` 通配证书，覆盖 `*.hitlee.de5.net`，有效至北京时间 **2027-01-30 17:49:54**。不需要为 codex 单独签证书。

续期由现有 **`snap.certbot.renew.timer`** 执行（不是 `certbot.timer`）。DNSHE auth/cleanup 钩子在 `/opt/certificate-monitor/dnshe_dns_hook.py`，凭据仍仅在云端 `/etc/letsencrypt/dnshe-api.json`。现有 `certificate-monitor.timer` 继续负责续期/到期监控及原邮件提醒。证书部署钩子继续承担 Nginx reload。

总览 `https://hitlee.de5.net` 保留 Basic 认证，现有卡片加四项 Codex 状态，共 18 项。采集每 30 秒，网页每 15 秒刷新；超过 90 秒标过期。

| 探测 | 含义 |
| --- | --- |
| `/edge-health` | 云端 Nginx HTTPS 入口可达 |
| `/diagnostics` | 携带目标电脑 Bearer 令牌，读取该电脑的实时 Bridge 健康；不再返回 Lee 总览缓存 |
| `/health` | 携带目标电脑 Bearer 令牌，经过其真实隧道检查 Bridge、辅助 App Server 和 Desktop IPC |
| SSH 入口状态 | 仅证明回环监听存在；须结合 Bridge 响应判断完整通路 |
| `/ws`、`/api/files/` | 需要配对认证；不提供匿名会话访问 |

浏览器网络接口无法唯一分辨 DNS、TLS 与接入网络故障，手机将这一层合并显示，随后区分云端、隧道、Bridge、App Server、Desktop IPC 与配对/WSS 问题。

## 本地状态与凭据

`deploy/windows/private/` 仅 Lee 与 SYSTEM 可访问，包含 settings、专用 SSH 密钥、固定 known_hosts、进程记录、日志及 state。密钥和令牌不要放进公开仓库。known_hosts 的云端指纹经既有可信 SSH 连接取得。

- `state/submissions.json`：提交前落盘的 SHA256 去重账本，不保存正文。重启后遇到已接收消息返回 `submission_state_unknown`，要求刷新历史确认，避免自动重复执行。最多 50000 条，不自动清空。
- `state/prompt-queue.json`：提示队列状态。不要为了排错删除；未确认的投递须核查历史。
- `logs/bridge.log`、`logs/tunnel.log`：生命周期与诊断信息，每个角色约 2 MiB × 5 轮转。不会记录 WebSocket 帧。
- `logs/launcher-*.log`：启动器退出记录与 supervisor 启动错误，各保留当前及上一份约 2 MiB 文件。

Android 签名密钥与密码在 `deploy/android/private/`。保留此目录，后续更新才能覆盖安装。证书 SHA256：`904f2aaaf1600593d7ba5a44d4ce8692b03c3387f2787923669e2b05487d1485`。

## 日常检查与升级

```powershell
Set-Location D:\MayEverying\sub2api\mobile\CodexRemote
Get-ScheduledTask -TaskName 'Lee-CodexRemote-*' | Select-Object TaskName,State
Invoke-RestMethod http://127.0.0.1:8787/health
$cmrSettings=Get-Content deploy/windows/private/settings.json -Raw | ConvertFrom-Json
$cmrHeaders=@{Authorization='Bearer '+$cmrSettings.token}
Invoke-RestMethod https://codex.hitlee.de5.net/health -Headers $cmrHeaders
Invoke-RestMethod https://codex.hitlee.de5.net/diagnostics -Headers $cmrHeaders
```

启动已停止的任务可使用 `Start-ScheduledTask -TaskName Lee-CodexRemote-bridge` 和对应 tunnel 任务。单实例锁避免同角色重复启动，核对完整命令，不会被复用为其他程序的旧 PID 阻塞。启动时仅按完整命令和创建时间清理已核验的遗留子进程；身份不一致时停止处理。

Bridge/SSH 子进程异常由 supervisor 退避重试，supervisor 退出由 PowerShell 启动器退避重试，最长约 60 秒。两个交互任务还同时配置每分钟重复触发，正常运行时 IgnoreNew，仅为整个启动器退出提供恢复兜底。实测系统默认 RestartOnFailure 没按预期触发，因此不单独依赖它。任务定义修改前备份在 `private/tasks-20261118-183856/`。任务仅在 Lee 登录时运行；禁用两个任务可停止周期恢复。

需要更新本部署进程时可执行 `scripts/restart-owned-supervisors.ps1`，仅更新 Bridge 时加 `-Role bridge`。可先加 `-InspectOnly`只读审阅。脚本核验supervisor身份及其启动器父进程，从已验证的PowerShell启动器清理完整专用树，再重启任务，避免留下仍在重试的孤立启动器。2026-11-19闪窗修复、备份和证据见 `docs/windows-hidden-launcher.md`。不要用于其他服务。

两个任务现在通过系统 GUI 宿主 `wscript.exe //B //Nologo launch-hidden.vbs <role>` 启动；由它隐藏启动并等待现有 PowerShell 启动器。实测整棵专用进程树无可见窗口，登录/每分钟触发与 IgnoreNew 保留。原直接 PowerShell 动作即使配置 Hidden 仍出现窗口，因此关闭后又被周期任务恢复。完整验证和回退见 [Windows 后台启动入口](windows-hidden-launcher.md)，动作修改前备份 `private/tasks-hidden-20261118-210327/`。

Desktop 更新后，supervisor 继续定位当前用户Appx随附的真实CLI；构建号变化仅记录提示，不阻止Bridge启动。`testedDesktopVersion`仅记录历史验证基线，无需为了小版本升级修改它。实际IPC消息版本、owner/活动状态、未知投递和持久去重继续检查；发现协议不兼容时暂停受影响控制并按日志适配，禁止回退到另一进程重复执行同一任务。

```powershell
$env:PATH='D:\Program_software\nodejs;'+$env:PATH
npm ci
npm run build
npm run typecheck
npm test
npm run android:sync -w @codex-mobile/mobile
& .\deploy\android\build-release.ps1
```

构建使用项目旁 `D:\MayEverying\sub2api\mobile\build-tools\sdk`、Gradle 缓存与 JDK22；不会更改系统 JAVA_HOME。`build-release.ps1` 只负责签名打包；先执行上面的前端构建与 Capacitor 同步。发布时递增 Android versionCode/versionName，并使用原签名。不要用上游 Windows 不兼容的 `build-apk.mjs` 代替本脚本。

APK 输出在 `apps/mobile/artifacts/`；当前发布版是 `codexremote-0.3.8-lee.6.apk`，旧 APK 保留。覆盖安装使用相同签名，保留配对信息和本地缓存。lee.4 已通过 ADB 安装；lee.5/lee.6 在手机暂不可连接期间完成构建/发布，实际安装及在线安装器验收待恢复连接后进行。

## 2026-11-18 项目列表与问答适配

手机首页按 Desktop 显式项目名称、顺序与会话归属显示，项目下默认五条，可展开其余。Recent/最近包含所有普通主会话，包括已设和未设项目的会话，按最后用户提问时间排序。只读 `CODEX_HOME/.codex-global-state.json` 中的白名单字段；projectless 显式记录优先，不按工作目录自动分组，不写回 Desktop 状态。连接、返回首页和前台首页每30秒刷新项目元数据。

Guardian review 辅助会话从列表、子代理条和完成通知中隐藏；普通子代理和正常审批继续显示。识别根据结构化 source/role 或精确的辅助会话名称，不匹配用户正文里的 guardian/review 字样。

历史 `<send_user_message_question_reply>` 回复显示问题与答案卡片；覆盖升级时同时迁移旧缓存中的有效封装，保留其他正文和附件，格式错误的内容仍按原文显示。待答卡支持选项、自由输入和明确的多选，在未选择时不自动提交默认值。手机和 Desktop 都可回答同一个请求，服务端投递前重新验证当前归属与问题身份。

回答有客户端消息、问题分组及逐题持久去重。Native 请求身份含 turnId，异步分组身份含当前待答题目集合；分组变化不能绕开同一道题的未知投递记录。逐题预留一次性检查整个批次，仅在确认调用任何投递接口前就已终止时释放。账本仍为版本1的 SHA256 记录，无需迁移或清空。断线后须拿到新待答快照才能提交；结果未知不自动重发，需先核对历史。保留 `state/submissions.json`，不要清空它来修复表单。测试脚本 `scripts/validate-mobile-questions.mjs inspect/verify` 为只读，`prepare` 只允许首次在既有独立会话发起一次无副作用问题，不操作工作聊天。

北京时间 2026-11-18 21:45，S25 在独立验收会话选择 `CMR_MOBILE_ANSWER_OK` 并提交，Desktop 收到一条结构化回答，继续回复相同标记；待答列表变为空。`evidence/mobile-questions-validation.json` 记录 `ok:true`、`structuredReplies:1`、`exactAgentAnswers:1`。本次实机覆盖异步问题；原生请求的回传、过期及重复保护由协议/回归测试验证，未声称实机覆盖所有原生问题类型。

最终服务端 **145通过、2跳过**，手机 **203通过**，全部类型检查及协议/服务端/手机构建、签名 Release 构建通过。实机发现并修正单选控件继承全局文本框宽度的问题；最终截图 `evidence/phone-lee3-question-form.png`、`phone-lee3-projects.png`。21:47 复核两条专用后台进程链，窗口数0、无重复实例；21:48 公网认证/列表/历史、18卡片总览及证书续期/监控 timer 正常。`unknown_message` 原因是前端先升级、Bridge 尚未切换，已在激活新 Bridge 后消失。

最终 APK SHA256：`dcf790d4c1918e7b38332d8aad153b3614756b32c1d36aa232ecd82f46c320d8`，签名仍为上文 Lee 证书。切换前配置/账本快照 `private/upgrade-lee3-20261118-212929/`；服务端 dist 在实现阶段已重建，没有旧版二进制快照。云端文档/元数据更新备份 `/var/backups/codex-remote/mobile-lee3-20261118-214727`；本次应用升级只重启专用 Bridge，隧道及其他业务没有重启。

## 2026-11-19 排序、缓存、多设备与更新

首页最近及项目内会话按 `lastPromptAt` 降序。服务端只读 Desktop `state_*.sqlite` 的 `recency_at_ms`/`recency_at`，并合并已接受用户消息的时间；持续输出、工具和未确认的排队输入不会把旧会话顶到前面。缺失/忙碌的数据库保留已知时间，没有可靠时间的会话放后面。

安卓按最后实际查看时间保留会话缓存：恰好7天仍保留，超过7天清除本地消息和历史分页位置。启动、恢复前台及前台每分钟执行；其他设备的旧缓存也会清理。后台收到消息不能延长查看期限。旧缓存没有查看时间时以其原 savedAt 作迁移起点，不因反复启动续期。轻量会话索引保留，重新点开可从电脑下载历史；Desktop 原始聊天及用户主动导出的文件不删除。原每设备24份会话缓存数量上限已移除，单会话500条保留原策略。

未填写工作目录时，Bridge 在目标电脑真实文档目录的 `Documents/Codex/日期/独立目录` 下创建会话，沿用 Desktop projectless 布局。Windows 文档路径由系统获取，支持重定向；显式目录仍须是目标电脑的绝对路径。用户要求此小改动不单独做验收，没有创建额外测试会话。

设备管理支持添加、昵称编辑、连接参数编辑、删除和首页下拉切换。既有单设备配置自动迁移，每台令牌用独立 Keystore 键保存；Preferences 只保存元数据。一次连接一台，切换从该设备首页开始；缓存仍按入口/令牌区分，设备昵称变化不触发连接重启。旧 runtime 会卸载，原生工作队列排空并停止旧后台后才激活新凭据。通知含设备 scope，旧设备通知不能打开当前设备的聊天；冷启动先捕获通知再停止旧后台，等待对应会话索引恢复后再打开。新增电脑仍需其自己的 Bridge 和可达入口，本次没有部署第二台电脑。

独立应用更新已接入设备管理和连接设置，静态清单及下载页不依赖电脑、Bridge 或桌面协议。发布与维护详见 [Android 在线更新](android-updates.md)。版本 `0.3.8-lee.5`/1205 使用原 Lee 签名；云端下载目录 `/opt/codex-remote/updates/android`，入口 `/updates/android/`。APK 不可变，页面/清单 no-store；只备份并 reload Nginx，没有新增端口或 DNS。Nginx 备份 `/var/backups/codex-remote/updates-20261119-002440-512096`。

切换前旧版服务端实际二进制保存在 `deploy/windows/private/upgrade-lee4-20261119-001540/server-dist`。只重启 Bridge；现有隧道和提交账本保留。任何回退都不得用旧 submissions.json/prompt-queue.json 覆盖实时账本。

S25 在此前阶段已通过 ADB 同签名覆盖安装 lee.4，用户随后说明暂不具备 USB 连接条件，要求先完成其他工作。因此 lee.5 的真实多设备切换、应用内下载/系统安装确认没有进行手机实测；不能把浏览器预览或发布检查当作真机验收。可在已安装的 lee.4 连接设置中检查更新，或用独立下载页取得新版覆盖安装。

最终验证：服务端148通过/2跳过，安卓前端273通过，原生24通过；类型检查和签名 Release 构建通过。Playwright 独立预览完成两台虚拟电脑保存/切换，393px宽度内容同为393px，截图 `output/playwright/device-manager-lee5.png`。独立审查修正昵称保存与切换并发，以及安全存储写后报错的凭据错配；新令牌先写不可变 credentialId 键，再在一次元数据更新中发布地址和指针，旧键提交后清理。

公网完整下载已核验4306750字节，最终 APK SHA256：`d2c1059047983b1afbaad413d6282915ec9ff74cdd08536a55acbb9dbc920477`。更新清单、目录页、index.html 均200/no-store，APK为正确MIME及immutable，匿名可读；证据 `evidence/published-update-lee5.json`。签名仍为原 Lee 证书。公网认证/列表/独立历史、总览18卡片、续期/证书监控 timer 与现有业务复核正常。

## 验证记录与边界

### 2026-11-20 Desktop自动升级导致Bridge停启修复

日志最早在北京时间08:34:42记录Desktop变为26.1111.9664.0；旧supervisor严格要求26.1111.2228.0，因此每分钟重试但不启动Bridge。本机8787无监听，SSH隧道虽在运行，云端无法取得Bridge响应。按用户要求，删除精确Desktop构建号启动锁，版本变化改为提示；同样放宽新电脑准备、导入及任务安装，避免其他入口继续硬阻断。真实Appx路径、CLI存在性、IPC消息版本、会话归属、未知投递保护和账本保留。没有修改settings中的历史基线来伪装验证通过。

源码/原设置备份 `deploy/windows/private/desktop-compat-20261120-154749/`。仅用维护脚本重启Bridge，15:49:23本机8787恢复监听；当前CLI0.169.1初始化成功，IPC ready为true。15:50公网WSS、310条会话列表及专用测试会话13轮历史读取成功，401/403认证边界正常；15:52云端总览18卡片、其他站点和证书timer正常。Windows工具14项与IPC/归属相关29项测试通过。WindowsPS5.1实际环境读取发现原嵌套命令引号丢失，改EncodedCommand后成功定位新Appx及C:/Users/Lee/.codex。没有改安卓代码或发布新APK；此次无需手机更新。S25未通过USB连接，未进行手机界面点击验收。

现用接入包改为 `artifacts/windows/codexremote-windows-host-20261120T075344377-83194d.zip`，78文件逐项hash/长度及无私有配置校验通过，SHA256 `8df2690c2dfa4ae5478654b3616845b35773edaf10319f0681ce806f145e3a62`。11月19日包保留为归档，后续接入勿使用其严格版本锁。云端README/AGENTS、shared-domain-windows.md及state.json已同步，备份 `/var/backups/codex-remote/desktop-compat-docs-20261120-155554`。此次原隧道未重启，submissions.json哈希保持不变。

### 2026-11-19 共享域名多电脑入口

统一入口通过严格的令牌映射选择回环上游。WebSocket 使用 `codex-mobile-v1, token.<base64url(UTF8令牌)>`；文件接口、健康和诊断使用 Bearer。缺失、未知、重复或混合凭据均拒绝，不默认进入 Lee 电脑；一台电脑离线不会把其请求送到另一台。每台新电脑本地生成令牌/Ed25519密钥，云端分配 `cmr-<id>` 账号和独占回环端口；SSH 只能反向监听获配端口，无命令、PTY、代理转发或任意目标转发。注册失败恢复配置；先核验有效 SSH 限制并 reload，最后才发布新公钥。

现有 Lee 的令牌、18787、账号及两个后台任务保留；此次只 reload Nginx，没有重启 Bridge、隧道或其他业务。主机注册工具 `/opt/codex-remote/shared_hosts.py`，注册表 `/etc/codex-remote/hosts.json` 与生成路由均 root0600。激活前备份 `/var/backups/codex-remote/shared-hosts-20261119-134810-009874`。维护/撤销时修改注册表须使用 `activate --apply` 重建，不能只改 map。完整流程见 [云端共享入口](shared-domain-cloud.md) 和 [Windows 接入工具](shared-domain-windows.md)。

实际云端隔离 Nginx 加两个临时后端通过41项检查，覆盖各自 WSS/上传/下载、跨电脑票据拒绝、无效/重复/混合令牌、跨域预检、离线无错误回退及公共更新保持可用。正式入口只读认证、297条会话列表和专用会话历史成功；其他站点、总览18卡片和证书 timer 正常。总览四项 Codex 状态仍只代表 Lee 电脑。证据 `evidence/shared-domain-isolation.json`、`shared-domain-cloud-verification.json`、`remote-validation.json`。

安卓 lee.6/1206 的连接诊断携带所选电脑令牌，未提供令牌时不读取任何电脑健康，认证失败有单独提示。使用原签名，APK SHA256 `56dd15447713c629db218e68de0aa4d67d69f437008ca57b367be41b089110f1`，4307378字节；公网更新页面、清单与完整下载校验通过。证据 `evidence/published-update-lee6.json`。服务端166通过/2跳过、手机277通过；新增云端和 Windows 工具测试见各自文档。没有第二台电脑远程连接信息，尚未真实接入第二台；S25未实装lee.6，没有将两后端模拟描述为两台电脑实机验收。

最终接入包 `artifacts/windows/codexremote-windows-host-20261119T054918805-a50e7b.zip`，33809984字节、78文件，SHA256 `2cea5e9e0dec9c57d9d27e03425cf0e75d595d12e3e4385823f6328105167f33`。逐项文件大小和hash经独立审查匹配，仅携带明确允许的运行时/脚本/说明，无private目录或私钥。Cloud工具24项、Windows工具14项测试通过，包含Windows PowerShell5.1真实中文输入输出。云端文档及元数据备份 `/var/backups/codex-remote/shared-domain-docs-20261119-135351-711853`。

### 2026-11-19 手机新任务归属与问答修复

用户报告的目录 `C:\Users\Lee\Documents\Codex\2026-11-19\df4eec8d-ee6b-41b8-b72e-e1bb7690118b` 对应 thread `01a1f1c1-2cbd-7dc2-8f56-914a399b29fd`。辅助 App Server 创建并持有该会话，Desktop 日志记录 `already has an active writer`；同时服务端仅从 Desktop snapshot 提取异步问题，辅助会话只支持原生问答请求，导致选项显示为历史文本。

修复后的 Windows 创建流程使用独立短生命周期 App Server：`thread/start` → `thread/name/set` 保存空会话 → 等待创建进程退出 → 用已安装 Desktop 注册的 `codex://threads/<id>` 打开 → 等待真实 IPC owner snapshot。当前 CLI 的空会话在首轮前没有 rollout；命名接口可正式持久化，无需执行模型或伪造历史。对照测试发现 `thread/unsubscribe` 返回成功后 writer 锁仍可留在进程中，因此不能通过停止共享辅助进程来切换单个任务。

新会话来源为 `codex-mobile-remote-desktop`，Bridge 重启后从元数据重新识别；接管失败时可查看历史，控制保持暂停，禁止辅助进程执行首条提示。创建连接立即订阅新会话事件。桌面会切到这个新会话；未登录或 IPC 不可用时先恢复桌面再创建。空会话暂名为“手机新会话”，首条成功提交后取其内容生成标题，尊重已由用户修改的名称。

旧的辅助会话补齐异步问题快照、最新历史恢复及选项回答；回复绑定原始 owner 和 turn，活动 turn 用 `turn/steer`，只有明确返回无活动 turn 才允许 `turn/start`。断线、过期、归属变化及结果不确定时停止投递，保留原有客户端、问题分组、逐题持久去重。多 Bridge 的订阅消息不再相互重复广播，另一个 follower 的订阅也不视为 writer 证明。

真实验收 thread `01a1f202-c9d0-7fb0-a181-6558e170f3ac` 在 **2781ms** 内由 Desktop 接管；从 Bridge 获得两个选项，提交后 Desktop 接受一条结构化 `steeringUserMessage`，回复 `CMR_HANDOFF_ANSWER_OK`，待答为0，辅助 App Server 的 turn 写入为0。证据 `evidence/desktop-handoff-validation.json`。首轮仅 unsubscribe 的失败证据与后续统计修正记录保留；不得重发已接受的验收提示或回答。`scripts/validate-desktop-handoff.mts verify` 只读会话并更新本地验收记录；其他阶段会创建或回答测试问题，不可当作只读复核。

服务端 **166通过、2跳过**，手机现有问题组件 **10通过**，全项目类型检查通过。2026-11-19 **12:22** 仅更新并重启专用 Bridge，原隧道 PID21220 和两份实时账本保留；旧二进制在 `deploy/windows/private/handoff-repair-20261119-122230/server-dist`。原问题会话已在确认中断后交回 Desktop，复核 owner 为true、active为false，没有发送新提示。公网列表、健康及已回答问题状态正常，证据 `evidence/handoff-repair-public-verification.json`。

本次无需更新 APK；仍沿用 lee.5。真实 Desktop、Bridge、WSS 提交链路已验收，未通过 S25 屏幕执行本次点击验收。回退只恢复旧 server-dist 并用维护脚本重启 Bridge，不能用备份覆盖实时 submissions/prompt-queue。

本地忽略目录 `evidence/` 保存测试与实机记录：

- 服务端 98 项通过、2 项跳过；手机前端 167 项通过；云端总览 11 项通过；Windows 进程身份 4 项通过；TypeScript/Vite/Release Gradle 构建通过。
- 专用桌面测试会话 `01a1ede6-6536-7103-a66e-749158d43081`，标题“CodexRemote 独立验收 2026-11-18”：历史、追加、引导、中断、审批请求及取消均已核验。手机也已向该会话发送指令并收到回复。
- 手机新建会话 `01a1ee24-1208-7bb1-9e8e-fea119bd2916`，工作目录 `D:\MayEverying\sub2api\mobile\CodexRemote\evidence\test-project`，已收到预期回复。Windows 路径校验已修复。
- SSH 子进程终止后约 4.55 秒恢复；Bridge 子进程树终止后约 3.84 秒恢复。相同消息跨连接复发只执行一次，Bridge 重启后再次提交被拒绝，历史仅一条。
- 同时终止两个专用 supervisor 后，修复后的启动器约 5.24 秒恢复完整连接。该次实际未观察到存活孤儿进程；孤儿识别规则另有进程身份测试，不将其描述为已实测回收存活孤儿。
- 同时终止两个 PowerShell 启动器后，实际观察到旧 supervisor 和子进程存活；周期触发拉起新启动器，验证归属后替换孤立进程树，本次约 17.81 秒恢复。恢复等待与周期触发相位有关，通常需等待下一分钟触发加初始化时间。
- 无令牌、错误令牌和错误 Origin 均返回 401；隧道账号远程命令和 18788 转发请求被拒绝；公网未新增端口。
- 手机后台返回及 Wi-Fi 关闭/恢复后界面恢复连接；Wi-Fi 已还原。蜂窝网络期间没有发送新指令，不能宣称完成独立蜂窝链路业务验证。
- 未实际验证电脑锁屏、Lee 注销后重新登录、整机断网/重启、手机安全锁屏后的长时后台行为；这些场景仍需日常观察。

早期测试输入缺少 `text_elements` 曾导致专用桌面测试会话渲染报错。适配器现统一补齐；通过 Desktop 归档/恢复及重开页面已验证历史恢复，未重启整个桌面程序。

独立代码评审还修复了落盘等待期间 owner/IPC 状态变更的竞态：真正投递前再次核对，不确定就暂停；队列落盘期间检测到竞争状态也暂停，保守保留消息标识，不自动重放。修复前失败与修复后回归记录保留在 evidence。

`scripts/validate-remote.mjs` 与 `scripts/validate-phone.mjs` 为只读复核。`validate-recovery.mjs verify-restart` 依赖既有记录。不要重跑 `validate-local.mjs baseline` 或 `validate-recovery.mjs submit`，它们是一次性创建/提交阶段。

## 回退与迁移

云端初始备份 `/var/backups/codex-remote/20261118-173538`，总览修改备份 `/var/backups/codex-remote/overview-20261118-174740`。Windows 与 Android 的 private 目录保留。

回退时先禁用上述两个 Lee 任务。若需要终止进程树，读取 `private/{bridge,tunnel}.lock.json`，先用 `Get-CimInstance Win32_Process` 核对 PID 的 CommandLine 是本目录 `deploy/windows/supervisor.mjs` 和正确角色，再对该 PID 执行 `taskkill /PID <PID> /T /F`，最后停止对应任务。不要对所有 node/ssh/codex 进程执行终止，也不要仅停止外层 PowerShell 后假定子进程均已退出。

云端只撤销新增 `zz-codex-remote` 站点（移至明确备份目录后 `nginx -t`、reload），恢复本次备份的总览 collector、刷新缓存，再撤销 codex 专用 SSH 配置/账号及该 DNS 记录。修改 SSH 前 `sshd -t`，仅 reload。保留其他站点、证书谱系、原 SSH 账号和校园网隧道。完整停用时也应撤掉总览四项卡片，避免将预期停机显示为故障。

迁移云主机时更新此 A 记录、迁移 Nginx/SSH 专用配置及证书自动续期钩子；通过可信渠道验证新主机指纹后再更新 Windows `known_hosts`。不必修改手机服务器地址。DNSHE API 如配置来源 IP 白名单，应同步新云 IP。
## 2026-11-20 lee.7 草稿与已有侧聊

已发布0.3.8-lee.7/versionCode1207，APK SHA256 `0321db1c3d25490a4b90a7f653b885718bf049e7ce5bafcf59edc719a8ba39fb`（4332310字节），原签名。公网更新清单、HTML及全量APK下载校验通过；S25未连接，最近确认实装仍lee.4。

本机草稿按profile/credential/endpoint/thread隔离，保存文本、发送方式和实际Blob，收到主机回执才清除已发版本；后台/切页保存、未知状态人工核对、超过七天未查看清理。目录与聊天页按正式父关联分组已有临时聊天，Guardian继续隐藏。329项手机测试、50项真实浏览器检查（包括完整浏览器重启、Blob字节、TTL/恢复竞态）通过；物理Android/软键盘尚未验收。

当前生产仍为Desktop自有stdio AppServer。手机创建侧聊暂时禁用：空闲未被Desktop持有的父会话已验证附属fork/角色持久化/桌面接管，但真实Desktop-owned父writer会使外部helper fork返回-32600；path也不会绕过此锁。不能将前一阶段可行性当作整个创建流程完成。已确认官方Desktop支持CODEX_APP_SERVER_WS_URL，隔离双WS同进程附属fork及父存活测试成功；共享owner迁移工具将先准备，不得在承载当前任务时重启Desktop或未经正式激活改变用户环境。说明与证据见docs/drafts-sidechats.md及evidence/sidechat-shared-owner-findings.json。

此次Bridge构建切换前备份 `deploy/windows/private/drafts-sidechats-20261120-170656/`；共享支持构建维护前另保留 `deploy/windows/private/shared-owner-code-20261120-181427/`，其旧dist取自此前实际部署的193测试版本接入包。维护仅重启专用Bridge，实时submissions.json哈希保持不变，独立反向SSH及当前Desktop持续运行。最终206项服务端测试通过（另2项跳过），类型检查通过；18:17公网WSS认证/317条列表/13轮独立历史及两个真实附属侧聊发现复核成功，创建能力仍false。完整创建仍待共享owner接入和真实桌面重启后的验收。

可选迁移工具已完成并独立复核，Windows 27/27 项通过。18:29 真实 Prepare 生成 `deploy/windows/private/shared-app-server-plans/20261120-182921-73065767d3d840f3a691c60f66e608eb`；当前 Desktop-running 的真实 Activate dry-run 正确拒绝，原 settings、两个任务 XML、User/System 环境均未改变。实际 GUI 入口来自 AppxManifest 的 ChatGPT.exe，未使用 Codex.exe stub 判关闭。中途退出仅按准确 before/after hash 和阶段恢复，严格核验活进程、已退出子树和监听者，不覆盖实时账本。

当前接入包 `artifacts/windows/codexremote-windows-host-20261120T103010241-380e4e.zip`，90 文件，SHA256 `d39728cf430b0c2bb50c7f9f6ffe10b10da2c922cd684667f9c9a7892c08f7f8`；已逐项核对 ZIP 文件、大小、hash、当前源码与 private 排除。它含可选迁移工具，默认仍只有 bridge/tunnel；没有绑定 Lee 的方案或凭据。

本机专用入口在 `artifacts/windows/activate-shared-codex-20261120.cmd`、`launch-shared-codex-20261120.cmd`、`rollback-shared-codex-20261120.cmd`。启用和回退要求用户先退出 Desktop；启用后以后须用 Launch 入口打开，普通开始菜单不会带共享连接环境。这些入口尚未执行，正式共享模式、真实模型/审批/桌面工具及手机创建验收仍待后续完成。



### 2026-12-06 Android lee.11 界面更新

已通过 Android 在线更新渠道发布 `0.3.8-lee.11`（`versionCode 1211`）。更新项目与最近会话列表、会话设置摘要、聊天卡片和设备管理样式。APK 沿用原签名。公网清单、下载页和完整 APK 已核验，旧版 APK 仍可下载。新版 APK SHA256 为 `b574918a3430acb47b05184b87c77401b28f11ccffda9ff00e24ffbef4fde98e`。

移动端类型检查、330 项测试及 Android Release 构建通过。ADB 未检测到 S25，软键盘、系统安全区、返回键和保留配对及缓存的覆盖安装待真机验收。


### 2026-12-08 Android lee.12 与 Windows Bridge 设置同步

Android 0.3.8-lee.12（1212）已发布到原在线更新渠道，沿用 Lee 签名。新版修复历史回合错序和手机缓存中的错位。根据旁聊验收，S25 已通过 USB 覆盖安装。公网完整下载核验 SHA-256 为 0b1345aa6939236c2278d537255bc97689b0c3def2a4b325160e16fa8bb915fd。

Windows 2026.12.08.2（序号 2）已通过原签名维护渠道发布。公网完整 ZIP 核验 SHA-256 为 40e3e1394b26c2240fbe8bdfff1d42d70368e2dcded57f92f6fd8d5358e50977。Lee 的维护任务已领取并验证更新，发布验收时等待桌面退出和空闲检查。等本机 /health 报告 windowsReleaseSequence=2 后，可用独立测试聊天验收 S25 的双向设置同步。
