import fs from 'node:fs';
import path from 'node:path';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const release=read('apps/mobile/artifacts/updates/latest.json');
const kit=read('evidence/windows-kit-lee7.json');
const browser=read('output/playwright/drafts-sidechats-qa-result.json');
const backup=read('evidence/drafts-sidechats-backup.json');
const codeBackup=read('evidence/shared-owner-code-backup.json');
const shared=read('evidence/shared-app-server-prepared.json');
const remote=read('evidence/remote-validation.json');
if(shared.mode!=='Prepare'||!shared.planDirectory)throw Error('A real Prepare result is required; do not record an unprepared activation');
const data={androidVersion:release.versionName,androidVersionCode:release.versionCode,
 androidPublishedVersion:release.versionName,androidPublishedVersionCode:release.versionCode,androidApkSha256:release.sha256,
 androidVersionMeaning:'published, not confirmed installed',windowsHostKit:path.basename(kit.zip),windowsHostKitSha256:kit.sha256,
 sideChatCreationMode:'disabled-stdio; optional shared-owner prepared, not activated',sharedAppServerActivated:false,
 sharedAppServerPrepared:true,sharedAppServerProductionAcceptance:false,
 sharedAppServerPlanName:path.basename(shared.planDirectory),
 windowsDraftsBackup:backup.backup,
 windowsSharedOwnerCodeBackup:codeBackup.backup,
 draftsAndSideChatsVerification:{mobilePassed:329,serverPassed:206,serverSkipped:2,browserPassed:browser.checksPassed,
  windowsToolsPassed:27,sharedOwnerIsolatedVerified:true,
  publicWssAndHistory:true,publicAttachedDiscovery:true,physicalAndroidVerified:false},
 features:['per-device-thread-durable-drafts','host-acknowledged-draft-clear','attached-sidechat-navigation'],
 documentationNote:`## CodexRemote lee.7 草稿与已有侧聊（2026-11-20）

本段为当前发布状态，优先于旧安卓版本记录。已发布 ${release.versionName}/${release.versionCode}，原签名，SHA256 ${release.sha256}。S25最近确认安装仍lee.4，未连接手机；可使用独立应用更新通道覆盖升级，不把发布当作实机验收。

新增按profile/凭据版本/入口/实际聊天ID隔离的文字、发送方式及真实Blob草稿；收到主机回执才CAS清除旧版本，等待期间新输入保留，未知不自动重发。查看/编辑续期，超过七天清理安卓本地正文和附件，不删除Desktop聊天。已有临时聊天进入对应主会话下拉菜单及聊天页切换，Guardian隐藏保留。

当前生产仍为Desktop自有stdio AppServer，手机新建侧聊明确禁用。真实Desktop-owned父writer会让helper正式attach fork返回-32600，path也不能绕过。官方CODEX_APP_SERVER_WS_URL共享WS机制与实际AppServerBridge API已隔离验证：父writer存活时一次正式fork、一次角色/边界注入，客户端退出后父会话仍可读取，重连同标识不重复创建，无模型请求。共享owner代码、Windows Prepare/Activate/Launch/Rollback工具及备份已准备（${path.basename(shared.planDirectory)}），未经用户退出Desktop并执行激活前不切换当前环境或重启Desktop。实际桌面历史、模型、审批、桌面工具仍待验收；WebSocket原生userVerification存在正式接口限制，详见/opt/codex-remote/drafts-sidechats.md与Windows源码deploy/windows/SHARED-APP-SERVER.md。

329项手机、206项服务端（2跳过）、${browser.checksPassed}项真实浏览器检查通过；公网WSS认证/${remote.checks.list.count}条列表/${remote.checks.history.turns}轮独立历史、两个已有关联侧聊及全量APK下载校验通过。原API、隧道、DNS、证书、Nginx及业务容器继续现状。Windows专用Bridge维护重启，备份${backup.backup}，不要用旧提交账本覆盖实时账本。

当前Windows接入包 ${path.basename(kit.zip)}，SHA256 ${kit.sha256}；含可选迁移工具但默认不激活共享模式。`,
};
fs.writeFileSync('evidence/drafts-deployment-record.json',JSON.stringify(data,null,2));
console.log(JSON.stringify({release:release.versionName,kit:path.basename(kit.zip),browserPassed:browser.checksPassed}));
