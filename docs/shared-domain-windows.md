# 通过共享域名接入另一台 Windows

全部电脑使用 `https://codex.hitlee.de5.net`，手机选择设备时由各自的配对令牌决定目标电脑。每台 Windows 在本机生成独立令牌和 Ed25519 密钥；云端为它分配受限 SSH 账号和回环监听。现有 Lee 电脑继续使用原令牌、账号、18787 和任务，无需重新安装。

## 获取工具包

2026 年 12 月 5 日起，Windows 接入包随附后台维护任务。新电脑运行本文的 `install-tasks.ps1` 后会自动检查和更新。已接入的电脑只需用可信新版接入包安装一次维护任务，之后不需要手动点击更新。更新入口与操作说明见下方「后台维护」。

维护者先在本仓库构建已包含 Windows 兼容补丁的服务端，再制作 ZIP：

```powershell
npm run build -w @codex-mobile/protocol
npm run build -w @codex-mobile/server
node scripts/package-windows-host.mjs --node D:\Program_software\nodejs\node.exe --node-license deploy/windows/vendor/node-v24.12.0-LICENSE.txt
```

输出在 `artifacts/windows/`，包括 ZIP、展开的目录和独立 SHA256 文件清单。工具只复制明确允许的部署脚本、服务端 dist/package.json、ws、protocol 的实际 dist/package.json、现有 Node 24 及许可证。npm workspace 的 protocol 链接会展开；不会复制 private、evidence、源码工作区、其他 node_modules 或账户配置。不要用上游下载的源码替换本仓库。新打包前必须重新构建服务端；打包工具不修改任何任务或运行中的进程。

## 在新 Windows 准备凭据

将 ZIP 完整解压到持久目录，例如 `C:\CodexRemote`。此目录内所有相对位置须保持不变；导入后不要移动目录。使用实际运行 Codex Desktop 的普通 Windows 账号打开 Windows PowerShell；不以 SYSTEM 或其他管理员账号运行。

脚本通过当前用户的 `Get-AppxPackage OpenAI.Codex` 定位当前资源 CLI，从真实用户目录和 `CODEX_HOME` 生成设置。自2026-11-20起，Desktop构建号变化只提示，不再拒绝准备、导入或启动；`testedDesktopVersion`保留历史验证基线，不能当作运行白名单。实际IPC消息版本、会话owner、投递去重等检查仍生效，协议不兼容或归属不明确时暂停控制。Desktop **26.1111.9664.0**/CLI **0.169.1**已完成公网连接、列表及历史复核；未来真实协议变化仍需适配。Windows PowerShell5.1查询Appx使用EncodedCommand，避免嵌套命令引号丢失。

```powershell
Set-Location C:\CodexRemote\<ZIP内的工具目录>
.\deploy\windows\prepare-shared-host.ps1 -Id office-pc -Nickname '办公室电脑'
```

ID 为 1 至 24 个小写字母、数字、连字符，以字母开头，并在云端全局唯一。不要给已经注册的电脑换 ID；手机昵称可独立修改。默认文件访问根为当前用户目录；需要其他工作目录时可在准备或导入时加 `-FileRoots @('C:\Users\实际用户名','D:\Work')`。脚本需要 Windows OpenSSH Client，但不会在准备或导入时建立 SSH 连接，也不会启动 Desktop。

脚本自动定位随包 Node、Windows PowerShell 和 SSH。8787 已被使用时会拒绝部署，不会终止占用它的程序。首次准备要求没有 `deploy/windows/private/`，避免覆盖现有安装。该目录 ACL 只授予当前账号与 SYSTEM；内含随机 hex64 令牌、新生成的无口令 Ed25519 私钥和 `registration-request.json`。私钥依靠本机 ACL 保护，不能复制到另一台电脑。

将 **`deploy/windows/private/registration-request.json`** 通过可信渠道交给云端维护者。这个请求含配对令牌，属于私密文件；不要上传到公开网站或仓库。其结构为：

```json
{"schemaVersion":1,"id":"office-pc","nickname":"办公室电脑","token":"<本机生成的64位十六进制令牌>","publicKey":"ssh-ed25519 <本机生成的公钥>"}
```

维护者按 [云端共享入口](shared-domain-cloud.md) 注册，返回 `registration-response.json`。响应无需包含令牌或私钥；包含原 ID/昵称、固定 HTTPS/SSH 域名、`cmr-<id>` 账号、18788 至 18999 范围内的分配端口、8787 本地端口，以及经可信云端连接取得的完整 Ed25519 主机公钥。必须从可信维护者渠道取得响应；格式检查不能证明公钥来源，工具不会用 `ssh-keyscan` 自动信任网络返回的密钥。

## 导入并安装任务

回到最初准备凭据的那台电脑、相同 Windows 账号与工具目录：

```powershell
.\deploy\windows\import-shared-host.ps1 -ResponsePath C:\Downloads\registration-response.json
```

导入先校验响应 schema、原 ID/昵称、固定域名、专用 SSH 用户、端口及 Ed25519 二进制格式，并验证本机私钥与原请求公钥相符，然后生成固定 known_hosts 和 settings。设置最后原子发布；校验失败不会生成可启动配置。它不会覆盖已有 settings，也不会安装或启动任务。请在本机查看 settings 的目录和文件访问根；令牌仍不应展示给其他人。

```powershell
.\deploy\windows\install-tasks.ps1
Start-ScheduledTask -TaskName CodexRemote-office-pc-bridge
Start-ScheduledTask -TaskName CodexRemote-office-pc-tunnel
```

两项任务以当前账号 Interactive/Limited 运行，通过 `wscript.exe → launch-hidden.vbs → launch.ps1` 隐藏启动，保留周期触发、退避恢复、进程身份核验和去重账本。任务名为 `CodexRemote-<id>-bridge/tunnel`；遇到同名任务会拒绝替换。使用过程中保持该账号登录、电脑联网和 Codex Desktop 运行。锁屏与注销不同；注销或睡眠期间不可控制该电脑。

手机在设备管理添加昵称、统一地址 `https://codex.hitlee.de5.net` 和该电脑 request/settings 里的令牌。令牌应仅经可信渠道带到自己的手机。认证健康检查也必须携带对应 Bearer 令牌；本机日志在 `deploy/windows/private/logs/`，state 中的提交及队列账本必须保留。维护重启现有 `restart-owned-supervisors.ps1` 仍针对 Lee 电脑；不要把它直接用于新电脑。升级新电脑前应按其 settings 的任务名和完整进程身份准备维护操作。

当前没有第二台 Windows 的访问条件：工具的参数、请求契约、包清单和 PowerShell 语法可以本地验证；第二台电脑真实准备、导入、登录恢复、锁屏和手机切换需在取得该电脑后验证。

## 后台维护

共享后台从当前用户的 Appx 读取 CLI、代码执行宿主和 Windows 配套工具，将同一版本保存到 `deploy/windows/private/desktop-runtime/<版本号>/app/resources`。启动时逐个核对 SHA-256，先验证新版本能运行，再切换。旧后台继续使用自己的文件，避免微软商店清理旧包时丢失 `codex-code-mode-host.exe`。启动器保留当前版本、上一个缓存版本和 Bridge 正在引用的版本。

本次改动涉及安装目录中的启动器。已使用原维护任务的电脑可以用下方命令更新启动器，单独更新 Bridge 版本不会替换这些文件。首次切换会等待桌面完全退出且任务空闲。检查 `private/appserver.child.json` 中的 `runtimeVersion` 和 `identity.executable`，并与 8788 的实际监听进程核对。运行时目录仅保存在本机。

现有安装请用收到的可信新版接入包，在运行 Codex Desktop 的同一 Windows 账号下执行一次。参数是原安装里的 `deploy\windows`，可从原 Bridge 计划任务的启动器路径确认。新安装由 `install-tasks.ps1` 完成这一步。

```powershell
powershell -NoProfile -File .\deploy\windows\install-maintenance.ps1 -ExistingWindowsDirectory 'C:\CodexRemote\原工具目录\deploy\windows'
```

维护任务以当前用户权限隐藏运行，在登录时和每十分钟访问 `https://codex.hitlee.de5.net/updates/windows/latest.json`。Bridge 离线时仍能下载。客户端使用接入包预置的 Ed25519 公钥验证清单，再验证 ZIP 的长度和 SHA-256。共享模式会检查当前 Appx 的 CLI 路径和 8788 的运行进程。桌面退出且各项检查确认空闲后，任务自动切换。失败时恢复上一版 Bridge。早期的独立 stdio Bridge 若没有维护状态接口，须等它不再监听，才能首次切换到能报告空闲状态的新版。

日志位于原安装的 `deploy/windows/private/maintenance/maintenance.log`。该目录下保存各版本和切换记录。配对资料及实时提交账本保存在原安装的 `private` 和 `private/state`，不要用旧压缩包覆盖这些目录。发布私钥位于发布机的 `deploy/windows/private/maintenance-signing.pem`，云端只需对应公钥。

发布者使用既有打包器生成 ZIP，随后执行 `node scripts/sign-windows-release.mjs <kit.zip> <递增序号> <版本名> <输出目录>`。通过阿里云的 `deploy/cloud/publish-windows-update.py` 发布输出目录中的清单及 ZIP，先发布 ZIP 再更新清单。更新器按递增序号拒绝重放。同一版本的包一旦发布就保持原内容。
