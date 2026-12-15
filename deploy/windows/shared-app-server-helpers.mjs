import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { validateDesktop } from './shared-host-helpers.mjs';

export const SHARED_APP_SERVER_URL='ws://127.0.0.1:8788';
export function publishChildRecord(file,record){
  const identity=record?.identity;
  if(!Number.isSafeInteger(record?.pid)||record.pid<=0||identity?.pid!==record.pid||!identity.executable||!identity.commandLine||!Number.isFinite(Date.parse(identity.createdAt)))throw Error('Cannot publish an incomplete child identity');
  const pending=file+'.'+randomUUID()+'.pending';
  try{fs.writeFileSync(pending,JSON.stringify(record),{flag:'wx'});fs.renameSync(pending,file);}
  finally{fs.rmSync(pending,{force:true});}
}
export function sharedAppServerConfiguration(settings){
  if(settings.sharedAppServerUrl===undefined||settings.sharedAppServerUrl===null||settings.sharedAppServerUrl===''){
    if(settings.sharedAppServerOwner!==undefined&&settings.sharedAppServerOwner!==null)throw Error('Shared owner has no endpoint');
    return null;
  }
  if(settings.sharedAppServerOwner!=='scheduled-task')throw Error('Shared AppServer requires explicit scheduled-task ownership');
  const value=settings.sharedAppServerUrl;
  if(typeof value!=='string'||value.trim()!==value)throw Error('Invalid shared endpoint');
  const url=new URL(value);
  if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||url.port!=='8788'||url.pathname!=='/'||url.username||url.password||url.search||url.hash)throw Error('Shared endpoint must be dedicated ws://127.0.0.1:8788 without credentials or path');
  return {url:SHARED_APP_SERVER_URL,owner:'scheduled-task'};
}
export function bridgeSharedEnvironment(settings,inherited){
  const config=sharedAppServerConfiguration(settings);
  const direct=Boolean(config)&&settings.sharedDirectControl===true;
  return {...inherited,CMR_APP_SERVER_WS_URL:config?.url??'',CMR_SHARED_DIRECT_CONTROL:direct?'1':'0',...(direct?{CMR_DESKTOP_IPC:'0'}:{})};
}
export function sharedAppServerCommand(settings,desktop,inherited){
  const config=sharedAppServerConfiguration(settings);
  if(!config)throw Error('Shared AppServer is disabled');
  validateDesktop({desktopVersion:desktop?.Version});
  for(const [name,value]of [['InstallLocation',desktop?.InstallLocation],['CODEX_HOME',settings.codexHome]]){
    if(typeof value!=='string'||!path.win32.isAbsolute(value)||/[\x00-\x1f"]/.test(value))throw Error('Invalid shared '+name);
  }
  const env={...inherited,CODEX_HOME:settings.codexHome};
  for(const name of Object.keys(env)){
    if(['CODEX_APP_SERVER_WS_URL','CODEX_APP_SERVER_FORCE_CLI','CMR_APP_SERVER_WS_URL','CODEX_CODE_MODE_HOST_PATH'].includes(name.toUpperCase()))delete env[name];
  }
  env.CODEX_CODE_MODE_HOST_PATH=path.win32.join(desktop.InstallLocation,'app','resources','codex-code-mode-host.exe');
  return {exe:path.win32.join(desktop.InstallLocation,'app','resources','codex.exe'),args:['app-server','--listen',config.url],env};
}
