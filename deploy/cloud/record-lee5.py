"""Record the published Android channel and current deployment facts after release checks."""
import datetime
import json
from pathlib import Path
import shutil

directory=Path('/opt/codex-remote')
manifest=json.loads((directory/'updates/android/latest.json').read_text())
assert manifest['versionCode']==1205 and manifest['versionName']=='0.3.8-lee.5'
files=[directory/'README.md',Path('/AGENTS.md'),directory/'state.json']
backup=Path('/var/backups/codex-remote')/('mobile-lee5-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
backup.mkdir(mode=0o700)
for file in files:shutil.copy2(file,backup/(file.parent.name+'-'+file.name))
marker='### CodexRemote lee.5：设备、缓存和独立更新（2026-11-19）'
assert marker not in files[1].read_text(), 'Already recorded; inspect before repeating'
text='''

### CodexRemote lee.5：设备、缓存和独立更新（2026-11-19）

Android 0.3.8-lee.5/versionCode1205 已签名构建并发布；此前 lee.4 已通过 ADB 覆盖安装，lee.5 尚未在 S25 实际安装，手机暂不可连接。不可把发布状态当作实机验收。每台电脑可保存独立昵称/入口/Keystore 配对令牌，一次连接一台；切换隔离会话状态、缓存与通知，旧单设备设置自动迁移。新增电脑仍需部署自己的 Bridge 和可达入口，未自动配置其他电脑。

会话按 lastPromptAt（最后用户提问时间）降序；Desktop state_*.sqlite 的 recency 字段只读，助手输出与工具活动不改变排序。缓存按最后实际查看计时，超过7天清除安卓本地消息及分页位置，保留轻量列表以便重新从电脑读取；不删除 Desktop 聊天。无旧查看时间时以旧缓存 savedAt 作一次迁移起点，后台接收不延长查看时间。未指定目录的新会话在目标电脑 Documents/Codex/日期/独立目录 下创建，沿用 Desktop projectless 存放方式。

更新通道完全由阿里云 Nginx 静态提供，不经过 Bridge/18787/WSS，不需要配对令牌。应用内连接设置有“应用更新”；备用下载页 https://codex.hitlee.de5.net/updates/android/，清单 /updates/android/latest.json。APK 位于 /opt/codex-remote/updates/android，版本化文件名不可替换，清单和HTML no-store，APK immutable。未新增端口或 DNS，不改变其他业务。Nginx 修改前备份 /var/backups/codex-remote/updates-20261119-002440-512096，nginx -t 后只 reload Nginx。

更新使用原 Lee 签名，原生核验 SHA256、包名、递增版本和当前签名集合，再交给 Android 系统确认。私钥只在 Windows deploy/android/private，不放云端公开目录。发布步骤见 Windows 源码 docs/android-updates.md：构建+原签名 → prepare-update.mjs → 上传 APK/清单临时目录 → publish-update.py；发布先原子放 APK，再HTML，最后latest.json。保留旧 APK，回退不可降低 versionCode。Desktop 升级后的协议复核仍必需，不要绕过 Bridge 版本锁。

本次服务端二进制切换前备份 Windows deploy/windows/private/upgrade-lee4-20261119-001540/server-dist；回退只能替换二进制/配置，保留实时 submissions.json 和 prompt-queue.json。云端本段文档备份见 state.json mobileUpdateBackup。手机恢复可连接后再验收多设备真实切换和应用内下载/安装；当前有源码回归、类型检查、原生策略测试、构建和静态通道校验。
'''
for file in files[:2]:file.write_text(file.read_text()+text)
state=json.loads(files[2].read_text())
state.update({'androidPublishedVersion':manifest['versionName'],'androidPublishedVersionCode':manifest['versionCode'],
 'androidLastInstalledVersion':'0.3.8-lee.4','androidLastInstalledVersionCode':1204,
 'androidVersion':manifest['versionName'],'androidVersionCode':manifest['versionCode'],'androidVersionMeaning':'published, not confirmed installed',
 'androidUpdateManifest':'https://codex.hitlee.de5.net/updates/android/latest.json',
 'androidUpdateDownloadPage':'https://codex.hitlee.de5.net/updates/android/',
 'androidApkSha256':manifest['sha256'],
 'mobileFeatures':['desktop-projects-and-recent','guardian-hidden','structured-questions-and-answers','last-user-prompt-sort','seven-day-local-view-retention','named-devices','independent-android-updates','projectless-default-directory'],
 'mobileUpdateBackup':str(backup),'mobileUpdatedAt':datetime.datetime.now(datetime.timezone.utc).isoformat()})
files[2].write_text(json.dumps(state,indent=2)+'\n')
print(json.dumps({'backup':str(backup),'publishedVersion':manifest['versionName'],'installedVersion':'0.3.8-lee.4'}))
