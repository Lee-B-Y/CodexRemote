# 在 Antigravity 中使用本机 Codex

Antigravity 通过 stdio 启动 `codex-desktop` MCP。适配器连接本机 `ws://127.0.0.1:8788`，与 Codex Desktop、CodexRemote 一起使用同一个共享 App Server。对话历史、项目目录、模型和执行权限都由这个后台管理。

首次安装或更新适配器时，在 CodexRemote 仓库运行下列命令。安装脚本会为当前 Windows 账号合并 Antigravity 的 `~/.gemini/config/mcp_config.json`，并保存原文件的备份。

```powershell
npm ci
npm run build -w @codex-mobile/protocol
npm run build -w @codex-mobile/server
node apps/server/scripts/install-antigravity-mcp.mjs
```

在 Antigravity 的 MCP 设置中刷新连接，确认 `codex-desktop` 已启用。可以先说「用 codex-desktop 列出最近五个 Codex 会话」，再指定其中一个继续对话。

| 工具 | 操作 |
| --- | --- |
| `codex_list_threads` | 列出或搜索已保存的会话。指定父会话时只列出其持久侧聊。 |
| `codex_read_thread` | 查看会话状态及用户消息和助手回复。用返回的 `nextCursor` 向前翻页；长消息可能截断。 |
| `codex_list_models` | 列出当前 Codex 后台可用的模型、默认思考强度和各模型支持的档位。 |
| `codex_send_message` | 在同一会话中开始新一轮，可用 `model`、`effort` 为本轮及后续轮次更新会话设置。后台会先恢复未载入的会话。 |
| `codex_fork_thread` | 从完整历史或指定回合创建分支。可设 `attached=true` 作为桌面侧聊，并为分支指定模型和强度。 |
| `codex_new_thread` | 创建持久对话，可指定项目目录、模型和强度。不指定目录时使用桌面的文档目录布局。 |

三个写入工具的 `model` 和 `effort` 都可省略；省略时继续使用 Codex 后台的默认值或会话现有设置。`codex_new_thread` 和 `codex_fork_thread` 还支持可选的 `modelProvider`。使用前可调用 `codex_list_models` 核对模型 ID 和可用档位，例如 `{"model":"gpt-6.2-sol","effort":"medium"}`。创建工具和会话读取结果会返回后台报告的模型和思考强度。

发送前会确认会话空闲。若提交后断线或超时，先用读取工具对照历史再决定是否重发。Codex 的审批或提问仍由原有客户端处理，MCP 只驱动对话并返回状态。工具可读取当前 Windows 账号的 Codex 会话，Antigravity 调用时应明确所要操作的会话和指令。

移除 Antigravity 配置中 `mcpServers.codex-desktop` 后刷新即可停用入口。已经保存的会话可以继续在 Codex Desktop 中使用。
