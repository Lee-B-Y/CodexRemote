# Android 独立在线更新

连接设置底部的“应用更新”直接访问阿里云静态目录，不依赖配对令牌、Bridge、CLI、WSS 或 Desktop。电脑离线或协议检查阻止 Bridge 启动时，手机仍可检查和安装已发布的新版；手机本身需要联网。不会启动时自动检查、下载或安装。

浏览器备用下载页：`https://codex.hitlee.de5.net/updates/android/`。App 界面无法打开时，可在手机浏览器访问此页，查看最新版本、更新说明、APK 下载链接及 SHA256。下载后用相同签名覆盖安装，无需先卸载；首次可能需允许当前浏览器安装未知应用，最终仍由 Android 确认安装。

固定清单：`https://codex.hitlee.de5.net/updates/android/latest.json`。版本1字段如下：

```json
{
  "schemaVersion": 1,
  "packageName": "dev.codexmobile.remote",
  "versionCode": 1204,
  "versionName": "0.3.8-lee.4",
  "apkUrl": "https://codex.hitlee.de5.net/updates/android/codexremote-1204-<hash前12位>.apk",
  "sha256": "<完整64位小写SHA256>",
  "notes": "可选的纯文本更新说明"
}
```

`schemaVersion`、包名、版本整数、版本名称、APK 地址及 SHA256 必填，`notes` 可选（最多8000字符）。版本号限制1至2100000000；清单最多32KiB，APK最多160MiB。更新客户端仅接受该 HTTPS 域名的 `/updates/android/` 中简单 APK 文件名，不接受端口、凭据、查询参数、fragment、编码路径或任何 HTTP 跳转。APK URL 应包含递增的版本号与哈希，发布后不替换内容。

下载后原生端核验清单 SHA256、真实包名、versionCode、versionName、当前已安装版本以及两者当前签名证书集合完全一致，随后打开 Android 系统安装界面。相同或更低 versionCode 被拒绝；不接受签名轮换。仍应使用现有 Lee 签名密钥，证书 SHA256 为 `904f2aaaf1600593d7ba5a44d4ce8692b03c3387f2787923669e2b05487d1485`。更新文件仅写入私有应用缓存，经已有 FileProvider 授予安装器只读权限。

首次点击“下载并安装”若未允许安装未知应用，只打开本 App 的设置页并提示返回后重试。不会自行更改权限；每次安装均由 Android 安装器要求用户确认。取消后可以重试，已验证缓存会复用。拒绝授权或取消安装不会清除配对信息或聊天缓存。

构建时递增 `apps/mobile/android/app/build.gradle` 的版本并使用原签名。构建、签名及 APK 元数据检查完成后，在项目目录准备静态发布文件：

```powershell
node deploy/android/prepare-update.mjs --apk apps/mobile/artifacts/<新版APK>.apk --version-code 1204 --version-name 0.3.8-lee.4 --notes "本次更新说明"
```

默认输出到项目的 `apps/mobile/artifacts/updates/`。该工具不构建、不签名、不上传；命令参数必须与 APK 的真实版本一致，原生端会复核。保持此版本目录及原签名密钥。

将 `deploy/cloud/provision-updates.py` 复制到私人阿里云主机后，先不带参数预览，再以已授权的 root 执行 `python3 provision-updates.py --apply`。它仅备份并添加现有 CodexRemote Nginx 站点中的静态更新路径，验证 `nginx -t` 后只 reload Nginx。公开发布目录为 `/opt/codex-remote/updates/android`，无需 Bridge 可用；不会新增监听端口。

将准备好的清单及对应 APK 复制到服务器临时目录，然后运行：

```sh
python3 publish-update.py --source /tmp/<本次发布目录>
```

发布工具检查清单、APK大小及SHA256，拒绝回退与同版替换，原清单及下载页备份到 `/var/backups/codex-remote/`。它先原子写入带版本的 APK，再原子替换转义后的静态 `index.html`，最后原子替换 `latest.json`；保留旧 APK，发布期间访问旧清单或旧页面的下载链接仍然有效。APK长期缓存，清单及下载页（目录入口和 `index.html`）均 `no-store`；不需要重启 Bridge 或重新 reload Nginx。仅上传公开发布文件，签名密钥和配对信息不应放入该目录。云端 README/AGENTS 由部署维护流程同步记录。

原生 Capacitor 插件名 `AppUpdates`，接口为 `getVersion()`、`checkForUpdate()`、`downloadAndInstall({manifest})`。以后新增功能可沿用这条独立升级通道。首次加入更新功能的版本仍需按现有方式覆盖安装，之后即可应用内更新。
