# Mobile questions and Desktop projects Implementation Plan

> For agentic workers: use subagent-driven-development for independent tasks, then a whole-change review.

**Goal:** S25 能正确阅读/回答agent问题，并与桌面项目、最近列表保持一致，隐藏Guardian review。

**Architecture:** 保留现有Bridge/IPC/SSH，扩展已认证WSS的项目和用户输入消息，前端新增问答卡片与项目视图。

**Tech Stack:** TypeScript/React/Vitest/Node/Capacitor，Windows用户会话。

**Spec:** ../specs/2026-11-18-mobile-questions-projects-design.md

## Constraints

不控制工作聊天；不写桌面global-state；不删除任何session；隐藏Guardian不等于关闭审批；未知owner不投递；同一回答不可自动重复提交；保留签名/令牌/账本。沿用当前已部署checkout，原实现未提交，禁止重置或覆盖其他工作。

## Task 1 项目与可见性（独立任务A）

- [x] 创建 apps/server/src/desktop-projects.ts，导出 readDesktopProjects(codexHome):Promise<{projects:DesktopProject[],available:boolean}>，只读白名单字段；测试server/test/desktop-projects.test.ts覆盖名称、排序、显式归属、projectless、损坏JSON。
- [x] 创建 apps/mobile/src/lib/threadVisibility.ts，导出isGuardianThread及必要过滤；测试明确Guardian和普通reviewer。
- [x] 修改ThreadList.tsx使用可选projects属性显示“项目”和“最近”；保留折叠、普通subagent展开；最近包括所有非Guardian主会话；更新threadList测试。新增独立project-navigation.css，避免与问答CSS并发冲突。
- [x] 不修改gateway/protocol/useRemote/App/ConversationScreen；交由主agent整合。先红再绿，返回测试证据与接口。

## Task 2 后端问答（独立任务B）

- [x] 在packages/protocol/src/index.ts加入spec的项目/问答类型及WSS接口。
- [x] 在server/src/user-input.ts提取、验证、匹配历史回答与当前待答；先写server/test/user-input.test.ts。
- [x] 在desktop-ipc-bridge.ts实现原生replyUserInput；在gateway.ts维护原生请求/异步快照及answer路由，持久reservation后再次验证owner/request，禁止重复投递。
- [x] gateway接入Task1的readDesktopProjects及projects.list/snapshot，打开/刷新会话发送用户输入权威快照，电脑处理后发送空快照。native callback不再落Unsupported。
- [x] gateway测试覆盖原生/异步、stale、重复、断连、不吞审批。只修改server/packages及本任务测试，不改手机端。

## Task 3 手机问答与整合（主agent）

- [x] mobile/types/protocol.ts复制稳定接口；userInput.ts安全解析历史回答与验证表单，测试失败后实现。
- [x] QuestionCard.tsx单/多选及自由回答，HistoryQuestionReply卡片，专用question-card.css；缓存保存规范化历史问答字段。
- [x] useRemote维护projects/input snapshots与确认回执，断连禁用表单、请求超时不重发；App与ConversationScreen绑定，统一Guardian过滤。
- [x] 测试表单、渲染、持久缓存与整体类型，更新Android版本1203/lee.3。

## Task 4 验证、部署、审查

- [x] 独立评审全部变更，处理阻塞项；npm tests/typecheck/build及Android release签名构建。
- [x] 保留原APK、备份配置和账本，仅重启专用Bridge，公网只读核验；独立测试会话问答回传，确认agent实际收到答案。
- [x] ADB覆盖安装并验证项目/最近/Guardian隐藏/历史卡片/答题。若手机不在本App不点其他应用，必要时只请求前台使用窗口。
- [x] 更新部署手册、/opt/codex-remote/README.md及/AGENTS.md，记录测试与未验证项，交付APK。

## Execution ledger

Ruling: 用户“完善该项目”批准上一轮问答设计，并明确新增项目/最近/Guardian行为，因此不重复等待设计确认。现有checkout是已部署自有改动，直接在此继续，按文件分配并行任务，避免无关worktree复制丢失运行状态。

Deployment note: 服务端 dist 在实现阶段已重新构建，未保留旧版二进制快照，不把当前 dist 描述为旧版备份。保留 lee.2 APK，切换前已备份配置与持久账本；回退不能覆盖期间新增的账本记录。现有 checkout 改动继续保留。
