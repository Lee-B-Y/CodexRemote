# Lee CodexRemote Implementation Plan

**Goal:** S25 可查看当前桌面会话、控制同一会话、在指定项目新建会话。

**Architecture:** Lee 登录用户 Bridge 与独立 SSH reverse，经阿里云独立 HTTPS 子域名转发；先通过协议兼容性门槛再部署公网。

**Tech Stack:** Node22+ / TypeScript / Windows计划任务 / OpenSSH / Nginx / Capacitor Android。

**Spec:** ../specs/2026-11-18-lee-deployment-design.md

## 约束

不修改当前任务；固定CLI真实路径与CODEX_HOME；只操作私人阿里云，不碰V100；未知状态禁止重复执行；原有服务无重启；认证覆盖公网控制通路；日志不记录token/任务正文。

## Task 1 本机协议门槛

- [x] 构建 protocol/server，scripts/probe-local.mjs 只读验证 initialize、列表、IPC版本与owner历史。结果保存本地忽略目录 evidence。
- [x] 在独立测试会话验证追加、审批与中断；不通过则停止公网阶段并记录wire差异。
- [x] 针对实测协议差异在 apps/server/test 增加失败用例，然后最小适配并运行server套件。

## Task 2 Windows 登录运行适配

- [x] apps/server/src/windows-runtime.ts 与 test/windows-runtime.test.ts：从实际 Desktop resources 路径选择CLI，目录不存在失败关闭，不回退PATH中的codex。
- [x] deploy/windows/ 下脚本定位桌面程序、设置CODEX_HOME、启动Bridge和SSH、退避/单实例/日志轮转；固定当前用户交互登录计划任务。现有密钥和任务不覆盖。
- [x] 单元测试覆盖旧CLI不误选、路径缺失、状态未知拒绝提交、重复clientUserMessageId处理；全套typecheck/tests通过。

## Task 3 云端入口

- [x] 只读确认DNS API、通配证书、端口，保存新增项前的备份。
- [x] 专用SSH账号/密钥/回环映射，独立Nginx站点及WebSocket参数；配置校验后reload。DNS仅增加codex记录。
- [x] 公网WSS正确token可连接、无token/错误origin拒绝；隧道中断显示独立错误，不影响其他业务。

## Task 4 Android 与总览

- [x] apps/mobile 显示分层连接诊断，补针对错误码的测试，保留现有token加密。
- [x] 核对现有 SDK 后，在项目旁缓存缺少的 Android36/Gradle 官方包，独立APK签名，安装S25并配对。
- [x] 总览新增运行状态/入口，不公开配对token，备份并验证原卡片。
- [x] 实测可执行的网络恢复；对需要用户实际切Wi-Fi/锁屏的项目准确标注未验证。记录部署、回退和签名保存位置。

## 最终记录

完整部署与验收见 `docs/LEE-DEPLOYMENT.md`；云端 `/opt/codex-remote/README.md` 及 `/AGENTS.md` 已同步。服务端98通过/2跳过、手机167通过、总览11通过，另有4项Windows进程身份测试；构建与typecheck通过。supervisor退出后约5.24秒恢复；整个启动器退出后的周期兜底与孤立进程替换实测约17.81秒恢复。

独立评审发现并修复落盘等待期间owner变化的竞态，以及守护进程遗留子进程/旧PID识别问题。实际故障注入还发现系统失败重启未按预期生效，因此启动器直接处理重试，同一计划任务加每分钟周期兜底（正常运行时IgnoreNew）。记录包括修复前失败和修复后恢复证据。

手机三项核心功能均已实测，Wi-Fi已还原。Windows锁屏/注销重登、整机重启、长时手机锁屏及独立蜂窝请求未验证，明确保留观察，不标为已通过。
