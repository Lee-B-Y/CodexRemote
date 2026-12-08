# Lee 的 CodexRemote 适配设计

用户提供的完整方案作为已授权设计：Windows Lee 登录会话运行 Bridge、独立反向 SSH、现有阿里云 Nginx HTTPS 443、S25 Android。工作目录为此独立源码克隆；不修改其他部署或当前 Codex 任务。

固定上游 bbb5daa4a7228d4660ca3471ab88571c879db0ec。当前 Desktop 26.1111.2228.0，真实 resources/codex.exe 为 0.169.0-alpha.11.1，CODEX_HOME=C:\Users\Lee\.codex。旧用户目录 CLI 0.167 不可替代。

先验证 App Server 初始化/主目录/列表/历史与 Desktop IPC 的实际帧版本、owner、历史增量。控制测试仅在独立测试项目和会话执行。未知协议版本、owner 丢失、提交状态不明应拒绝控制和自动重发，不能回退启动同一活动任务。

连接链：S25 → https://codex.hitlee.de5.net:443/ws → Nginx → 127.0.0.1:18787 → 独立 SSH reverse → Windows 127.0.0.1:8787 → Desktop IPC / 辅助 app-server。不能依赖校园网 43550/43551/43560。

使用专用无交互隧道账号，仅允许回环 18787，专用密钥和主机密钥校验。Bridge 和隧道由 Lee 登录任务运行，无 SYSTEM 或最高权限；单实例、有界日志、退避重连。云端只 reload 新 Nginx 站点，先备份、nginx -t，无新公网端口。不改 Sub2API provider 或 Key。

独立至少32字符配对 token，不写URL或APK；手机使用原Android Keystore存储。APK采用保留的专有签名。诊断区分DNS/TLS、Nginx入口、SSH映射、Bridge、app-server与IPC；总览不得把IPC ready当作完整协议通过。

验收：历史可见、指定项目新会话、同一桌面测试会话追加与中断、测试审批、认证拒绝、断线增量恢复/重复提交防护。协议不通过时不开放公网并记录准确阻塞；无法通过实测的锁屏/移动网络切换不得声称通过。回退只停本任务新增项。
