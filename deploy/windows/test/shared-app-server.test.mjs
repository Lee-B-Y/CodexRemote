import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedAppServerConfiguration, sharedAppServerCommand, bridgeSharedEnvironment } from '../shared-app-server-helpers.mjs';
import { sameProcess } from '../process-ownership.mjs';
import { isAllowedKitPath } from '../shared-host-helpers.mjs';
import { publishChildRecord } from '../shared-app-server-helpers.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const settings={codexHome:'C:\\Users\\Alice\\.codex',desktopInstallDirectory:'C:\\stale',sharedAppServerUrl:'ws://127.0.0.1:8788',sharedAppServerOwner:'scheduled-task'};
const desktop={InstallLocation:'C:\\Program Files\\WindowsApps\\OpenAI.Codex_current',Version:'26.1111.9664.0'};
test('shared app server stays disabled by default and never inherits a stale bridge endpoint',()=>{
 assert.equal(sharedAppServerConfiguration({}),null);
 assert.deepEqual(bridgeSharedEnvironment({}, {KEEP:'1',CMR_APP_SERVER_WS_URL:'ws://127.0.0.1:9999',CMR_SHARED_DIRECT_CONTROL:'1'}),{KEEP:'1',CMR_APP_SERVER_WS_URL:'',CMR_SHARED_DIRECT_CONTROL:'0'});
 assert.equal(bridgeSharedEnvironment(settings,{}).CMR_APP_SERVER_WS_URL,'ws://127.0.0.1:8788');
  assert.deepEqual(bridgeSharedEnvironment({...settings,sharedDirectControl:true},{CMR_DESKTOP_IPC:'1'}),{CMR_DESKTOP_IPC:'0',CMR_APP_SERVER_WS_URL:'ws://127.0.0.1:8788',CMR_SHARED_DIRECT_CONTROL:'1'});
});
test('only explicit scheduled ownership and the dedicated loopback endpoint are accepted',()=>{
 assert.equal(sharedAppServerConfiguration(settings).url,'ws://127.0.0.1:8788');
 for(const extra of [{sharedAppServerOwner:undefined},{sharedAppServerOwner:'bridge'},{sharedAppServerUrl:'ws://0.0.0.0:8788'},{sharedAppServerUrl:'wss://127.0.0.1:8788'},{sharedAppServerUrl:'ws://127.0.0.1:8788/path'},{sharedAppServerUrl:'ws://token@127.0.0.1:8788'},{sharedAppServerUrl:'ws://127.0.0.1:8788/?token=x'},{sharedAppServerUrl:'ws://127.0.0.1:8788/#x'},{sharedAppServerUrl:'ws://127.0.0.1:8787'}])assert.throws(()=>sharedAppServerConfiguration({...settings,...extra}));
});
test('shared owner uses the current Appx resource CLI and clears recursive client routing',()=>{
 const command=sharedAppServerCommand(settings,desktop,{CODEX_APP_SERVER_WS_URL:'ws://old',CODEX_APP_SERVER_FORCE_CLI:'1',CMR_APP_SERVER_WS_URL:'ws://old',PATH:'unchanged'});
 assert.equal(command.exe,'C:\\Program Files\\WindowsApps\\OpenAI.Codex_current\\app\\resources\\codex.exe');
 assert.deepEqual(command.args,['app-server','--listen','ws://127.0.0.1:8788']);
 assert.equal(command.env.CODEX_HOME,settings.codexHome);
 for(const name of ['CODEX_APP_SERVER_WS_URL','CODEX_APP_SERVER_FORCE_CLI','CMR_APP_SERVER_WS_URL'])assert.equal(name in command.env,false);
 assert.equal(command.env.PATH,'unchanged');
 assert.throws(()=>sharedAppServerCommand({},desktop,{}),/disabled/i);
});
test('the bridge child identity cannot match or terminate the independently owned shared CLI',()=>{
 const command=sharedAppServerCommand(settings,desktop,{});
 const actual={pid:42,executable:command.exe,commandLine:[command.exe,...command.args].map(x=>'"'+x+'"').join(' '),createdAt:'2026-11-20T10:00:00Z'};
 const record={pid:42,identity:actual};
 assert.equal(sameProcess(record,actual,command),true);
 assert.equal(sameProcess(record,actual,{exe:'C:\\node.exe',args:['C:\\kit\\apps\\server\\dist\\index.js']}),false);
 assert.equal(sameProcess(record,{...actual,createdAt:'2026-11-20T10:01:00Z'},command),false);
});
test('the kit carries only public migration code and never its private plans or backups',()=>{
 for(const name of ['shared-app-server.ps1','shared-app-server-common.ps1','shared-app-server-helpers.mjs'])assert.equal(isAllowedKitPath('deploy/windows/'+name),true,name);
 for(const name of ['deploy/windows/private/shared-app-server-plans/plan.json','deploy/windows/private/shared-app-server-plans/settings.before.json','output/shared-app-server/settings.json'])assert.equal(isAllowedKitPath(name),false,name);
});
test('child ownership is atomically published only with a complete process identity',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-child-record-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'appserver.child.json');fs.writeFileSync(file,'original');
 assert.throws(()=>publishChildRecord(file,{pid:42}),/identity/i);assert.equal(fs.readFileSync(file,'utf8'),'original');
 const record={pid:42,identity:{pid:42,executable:'C:\\app\\codex.exe',commandLine:'codex.exe app-server',createdAt:'2026-11-20T10:00:00Z'}};
 publishChildRecord(file,record);assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),record);assert.deepEqual(fs.readdirSync(root),['appserver.child.json']);
});
