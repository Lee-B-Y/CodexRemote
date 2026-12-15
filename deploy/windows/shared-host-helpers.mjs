import path from 'node:path';

export const TESTED_DESKTOP_VERSION='26.1111.2228.0';
export const PUBLIC_URL='https://codex.hitlee.de5.net';
export const SSH_HOST='hitlee.de5.net';
const idPattern=/^[a-z][a-z0-9-]{0,23}$/;
function requireValue(ok,message){if(!ok)throw Error(message);}
function objectKeys(value,keys,label){
  requireValue(value&&typeof value==='object'&&!Array.isArray(value),`Invalid ${label}`);
  requireValue(Object.keys(value).sort().join(',')===[...keys].sort().join(','),`Unexpected or missing ${label} fields`);
}
export function validateId(id){requireValue(typeof id==='string'&&idPattern.test(id),'Host ID must match [a-z][a-z0-9-]{0,23}');return id;}
export function validateNickname(nickname){requireValue(typeof nickname==='string'&&nickname.trim()===nickname&&nickname.length>0&&nickname.length<=80&&!/[\x00-\x1f\x7f]/.test(nickname),'Nickname must be 1..80 characters without control characters');return nickname;}
export function validateEd25519Key(key){
  requireValue(typeof key==='string'&&/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/.test(key),'Expected a single Ed25519 SSH public key without comment');
  const encoded=key.slice(12),bytes=Buffer.from(encoded,'base64');
  requireValue(bytes.toString('base64')===encoded,'Noncanonical SSH key encoding');
  requireValue(bytes.length===51&&bytes.readUInt32BE(0)===11&&bytes.subarray(4,15).toString('ascii')==='ssh-ed25519'&&bytes.readUInt32BE(15)===32,'Invalid Ed25519 SSH key fields');
  return key;
}
export function validateRequest(request){
  objectKeys(request,['schemaVersion','id','nickname','token','publicKey'],'registration request');
  requireValue(request.schemaVersion===1,'Unsupported request schemaVersion');
  validateId(request.id);validateNickname(request.nickname);
  requireValue(typeof request.token==='string'&&/^[a-f0-9]{64}$/.test(request.token),'Expected a locally generated hex64 token');
  validateEd25519Key(request.publicKey);return request;
}
export function validateResponse(response,request){
  validateRequest(request);
  objectKeys(response,['schemaVersion','id','nickname','publicUrl','sshHost','sshUser','remotePort','localPort','sshHostKey'],'registration response');
  requireValue(response.schemaVersion===1,'Unsupported response schemaVersion');
  requireValue(response.id===request.id&&response.nickname===request.nickname,'Cloud response identity does not match this local registration request');
  requireValue(response.publicUrl===PUBLIC_URL&&response.sshHost===SSH_HOST,'Unexpected cloud domain');
  requireValue(response.sshUser==='cmr-'+request.id,'Unexpected dedicated SSH user');
  requireValue(Number.isInteger(response.remotePort)&&response.remotePort>=18788&&response.remotePort<=18999,'Remote port is outside the shared-host allocation range');
  requireValue(response.localPort===8787,'Local Bridge port must be 8787');
  validateEd25519Key(response.sshHostKey);return response;
}
export function validateDesktop(local){
  // The package build is metadata. DesktopIpcBridge validates actual message
  // versions and authority before allowing control, including after upgrades.
  requireValue(typeof local?.desktopVersion==='string'&&/^\d+\.\d+\.\d+\.\d+$/.test(local.desktopVersion)&&!/\s/.test(local.desktopVersion),'Desktop package version is missing or invalid');
  return local;
}
export function buildHostSettings(request,response,local){
  validateResponse(response,request);validateDesktop(local);
  for(const key of ['node','powershell','ssh','codexHome','desktopInstallDirectory'])requireValue(typeof local[key]==='string'&&path.win32.isAbsolute(local[key])&&!/[\x00-\x1f]/.test(local[key]),`Invalid local ${key} path`);
  requireValue(typeof local.account==='string'&&local.account.includes('\\')&&!/[\x00-\x1f]/.test(local.account),'Missing current Windows account');
  requireValue(typeof local.accountSid==='string'&&/^S-\d-(\d+-)+\d+$/.test(local.accountSid)&&!['S-1-5-18','S-1-5-19','S-1-5-20'].includes(local.accountSid),'Expected an interactive Windows user SID');
  requireValue(Array.isArray(local.fileRoots)&&local.fileRoots.length>0&&local.fileRoots.every(p=>typeof p==='string'&&path.win32.isAbsolute(p)&&!/[\x00-\x1f,]/.test(p)),'File roots must be absolute Windows paths without commas');
  return {node:local.node,powershell:local.powershell,ssh:local.ssh,codexHome:local.codexHome,desktopInstallDirectory:local.desktopInstallDirectory,
    testedDesktopVersion:TESTED_DESKTOP_VERSION,account:local.account,accountSid:local.accountSid,fileRoots:local.fileRoots,
    token:request.token,publicUrl:response.publicUrl,sshHost:response.sshHost,tunnelUser:response.sshUser,
    localPort:response.localPort,remotePort:response.remotePort,serverId:request.id,nickname:request.nickname,taskPrefix:'CodexRemote-'+request.id};
}
export function supervisorParameters(settings){
  const localPort=settings.localPort??8787,remotePort=settings.remotePort??18787,serverId=settings.serverId??'lee-windows-codex';
  for(const [name,value] of [['localPort',localPort],['remotePort',remotePort]])requireValue(Number.isInteger(value)&&value>=1&&value<=65535,`Invalid ${name}`);
  validateId(serverId);return {localPort,remotePort,serverId};
}
export const KIT_WINDOWS_FILES=Object.freeze(['install-tasks.ps1','launch-hidden.vbs','launch.ps1','process-ownership.mjs','supervisor.mjs','desktop-runtime.mjs','shared-host-helpers.mjs','shared-host.mjs','shared-host-common.ps1','prepare-shared-host.ps1','import-shared-host.ps1','shared-app-server-helpers.mjs','shared-app-server-common.ps1','shared-app-server.ps1','SHARED-APP-SERVER.md','install-maintenance.ps1','maintenance-launch.ps1','maintenance-roles.ps1','maintenance.mjs','maintenance-core.mjs','maintenance-release.pub.pem']);
export function isAllowedKitPath(filename){
  if(typeof filename!=='string'||filename.includes('\\')||filename.split('/').some(x=>['','..','.','private','evidence','.codex','.codox'].includes(x)))return false;
  if(KIT_WINDOWS_FILES.some(name=>filename==='deploy/windows/'+name))return true;
  if(['LICENSE','runtime/node.exe','runtime/LICENSE','apps/server/package.json','node_modules/@codex-mobile/protocol/package.json','docs/shared-domain-windows.md','docs/shared-domain-cloud.md'].includes(filename))return true;
  if(/^(apps\/server\/dist|node_modules\/@codex-mobile\/protocol\/dist)\/.+\.(js|mjs|cjs|json|map|ts)$/.test(filename))return true;
  return /^node_modules\/ws\/(package\.json|LICENSE|README\.md|browser\.js|index\.js|wrapper\.mjs|lib\/[a-z0-9_-]+\.js)$/.test(filename);
}
