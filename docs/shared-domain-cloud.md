# 共享域名云端工具

同一个 `https://codex.hitlee.de5.net` 由配对令牌选择 Windows。每台 Windows 有独立令牌、SSH 公钥、隧道账户和回环监听端口。令牌授予整台 Windows Bridge 的能力；同一台 Windows 内没有按安卓用户或会话划分的权限。

工具为 `deploy/cloud/shared_hosts.py`，只依赖 Python 3 标准库，直接在自有阿里云服务器以 root 运行。它不运行 Codex，不增加公开端口、网关进程、证书或 DNS。Windows 侧步骤见 [接入 Windows](shared-domain-windows.md)。

## 首次启用

先通过已有可信通道准备只含当前主机的私有 JSON 文件，目录 `0700`、文件 `0600`。当前主机固定保留 `lee-main`、原令牌、`codex-remote-tunnel` 和 `18787`：

```json
{
  "schemaVersion": 1,
  "hosts": [{
    "id": "lee-main",
    "nickname": "Lee Windows",
    "token": "<从原设置读取的现有令牌>",
    "port": 18787,
    "sshUser": "codex-remote-tunnel",
    "enabled": true
  }]
}
```

占位符必须换成现有令牌；有效格式为 32–256 个 ASCII 字母、数字、下划线或连字符。不要重新生成主机令牌。工具从 stdin 接收凭据，不把令牌写入命令行、URL、预览或返回结果。

```sh
umask 077
python3 /opt/codex-remote/shared_hosts.py bootstrap < /root/cmr-bootstrap.json
python3 /opt/codex-remote/shared_hosts.py bootstrap --apply < /root/cmr-bootstrap.json
```

不带 `--apply` 只校验输入并输出隐藏令牌的 JSON 计划，不修改服务器。`--apply` 首次创建 root `0600` 的 `/etc/codex-remote/hosts.json`，该目录为 `0700`；已存在时 bootstrap 拒绝覆盖，应使用 activate。

## 注册另一台 Windows

Windows 工具在目标电脑上生成独立密钥和令牌，导出私有 request；不要复制 Lee 的 SSH 私钥到另一台电脑。请求契约：

```json
{
  "schemaVersion": 1,
  "id": "office",
  "nickname": "办公室电脑",
  "token": "<目标电脑本地生成的 hex64 令牌>",
  "publicKey": "ssh-ed25519 <目标电脑的公钥>"
}
```

`id` 为 `[a-z][a-z0-9-]{0,23}`，昵称 1–80 字符，公钥必须是结构有效的 Ed25519 公钥。重复 id、令牌、端口、SSH 用户均拒绝，包括已停用的记录。

```sh
umask 077
python3 /opt/codex-remote/shared_hosts.py register < /root/office-request.json
python3 /opt/codex-remote/shared_hosts.py register --apply \
  < /root/office-request.json > /root/office-response.json
chmod 600 /root/office-response.json
```

预览只校验请求字段，实际注册在持有文件锁时检查最新 registry、账号和监听端口。端口从 `18788..18999` 中自动分配，绑定到 `127.0.0.1`，保留旧主机 `18787`。注册创建 `cmr-<id>` 专用 nologin 账户，限制为 publickey、远程 TCP 转发、单一 `PermitListen 127.0.0.1:<port>`、`PermitOpen none`、`GatewayPorts no`、`MaxSessions 0`，禁止 PTY、代理/X11 转发及用户 rc。

工具先安装并校验受限 SSH 配置、核对 `sshd -T -C` 的有效限制，再 reload SSH 与 Nginx，最后才发布新账户的 `authorized_keys`。已有主机的账户、隧道和密钥不变。

stdout 的成功结果仅为以下 response（备份路径等维护信息写 stderr）：

```json
{
  "schemaVersion": 1,
  "id": "office",
  "nickname": "办公室电脑",
  "publicUrl": "https://codex.hitlee.de5.net",
  "sshHost": "hitlee.de5.net",
  "sshUser": "cmr-office",
  "remotePort": 18788,
  "localPort": 8787,
  "sshHostKey": "ssh-ed25519 <可信云端公钥>"
}
```

主机公钥直接读取本机 `/etc/ssh/ssh_host_ed25519_key.pub`，不是从未经验证的网络扫描获取。将 response 经可信通道导回生成 request 的 Windows；response 不含配对令牌或 SSH 私钥。

## 路由及兼容性

`render_maps(registry)` 返回 root `0600` 的 `/etc/nginx/conf.d/codex-remote-routing.conf`；`render_site(existingText)` 只替换现有 `/ws`、`/api/files/`、`/health`、`/diagnostics` 四段 location。所有 `/updates/android/` 静态段、根入口、`/edge-health` 及未知路径 404 原样保留。

- WebSocket 必须恰好包含 `codex-mobile-v1, token.<base64url(UTF8令牌)>`，逗号两侧允许空格或制表符。协议名和令牌大小写敏感，整个值锚定；同时带 Authorization、重复协议或多令牌均 401。
- `/api/files/`、`/health`、`/diagnostics` 必须恰好携带 `Authorization: Bearer <原始令牌>`。同时带 WebSocket 协议凭据、重复/多值 Bearer、未知或缺失令牌均 401，不存在默认 Windows。
- `/health`、`/diagnostics` 的实际请求只允许认证 GET；diagnostics 转发到所选主机 `/health`，不再返回主机 A 的共享状态文件。
- 文件和诊断 OPTIONS 在 Nginx 返回 204，不转发。CORS 允许 `https://localhost`、`http://localhost`、`capacitor://localhost` 及共享 HTTPS 域名；允许 Authorization、Content-Type 和上传使用的 X-CMR-Filename。实际请求仍验证令牌及 Origin，文件和 WebSocket 继续由 Bridge 二次验证。
- 动态代理 location 关闭访问日志；输入或生成的配置不会打印到控制台。不要把令牌放 query，也不要公开 registry、map 或私有备份。

旧版安卓匿名健康探测在启用后会收到 401，应使用带选中设备 Bearer 的版本。云端总览直接探测原 `127.0.0.1:18787` 的条目继续表示主机 Lee，并不代表当前手机选择的另一台电脑。

## 停用、重渲染与回滚

在 root 私有 registry 中把目标 `enabled` 改为 `false` 后执行：

```sh
python3 /opt/codex-remote/shared_hosts.py activate
python3 /opt/codex-remote/shared_hosts.py activate --apply
```

停用记录不会出现在路由 map，端口及身份仍保留。activate 只 reload Nginx，不修改 SSH 或 Windows 任务。预览不读取/输出 registry 的秘密；apply 在 `/etc/codex-remote/.lock` 的排他锁内处理，避免并行工具操作覆盖状态。手工编辑 registry 也应先备份并避免与工具并行。

每次应用在 `/var/backups/codex-remote/shared-hosts-<时间>/` 创建 root 私有备份；`manifest.json` 标明每个原路径、备份文件和权限。工具在写入前保存全部旧文件，只有 `nginx -t`（新注册还要求 `sshd -t` 和有效策略检查）成功后才 reload 必要服务。

失败时恢复 registry/map/site，删除新文件并重新加载已受影响服务；新账号先撤 key、终止专用连接，再撤回限制并删除账号。如果撤销访问本身失败，仍尽力恢复 registry/map/site，但保留受限 SSH 配置并明确报告 `Rollback incomplete`，需要管理员检查专用账户和备份。不要用旧提交账本覆盖实时账本，也不要重启其他业务容器。

本地单元测试不操作云端：

```sh
python -m unittest discover -s deploy/cloud/test -v
```

实际激活前还应在独立回环 Nginx 实例中用两个临时上游验证 WS/文件令牌隔离、非法凭据、Origin 和匿名静态更新；生产切换后验证原主机认证健康与已发布 APK 的静态地址。
