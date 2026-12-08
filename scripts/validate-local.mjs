import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppServerBridge } from '../apps/server/dist/app-server-bridge.js';
import { DesktopIpcBridge, conversationIsActive } from '../apps/server/dist/desktop-ipc-bridge.js';

const home='C:\\Users\\Lee\\.codex', cli=process.env.CODEX_BIN;
if(!cli?.endsWith('app\\resources\\codex.exe')) throw Error('Use the installed Desktop resources CLI');
const app=new AppServerBridge({codexBin:cli,env:{...process.env,CODEX_HOME:home},expectedCodexHome:home,requestTimeoutMs:25000});
const ipc=new DesktopIpcBridge(true);
const reportPath='evidence/local-control.json';
const report=fs.existsSync(reportPath)?JSON.parse(fs.readFileSync(reportPath)):{};
const stage=process.argv[2]??'baseline';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitFor=async(fn,ms=90000)=>{const until=Date.now()+ms;while(Date.now()<until){const value=fn();if(value)return value;await sleep(300);}throw Error('Validation condition timed out');};
const summary=c=>({id:c?.id,cwd:c?.cwd,runtime:c?.threadRuntimeStatus,turnCount:c?.turns?.length,historyKind:c?.turnHistory?.kind,historyEntityCount:Object.keys(c?.turnHistory?.history?.entitiesByKey??{}).length});
app.on('diagnostic',()=>{});ipc.on('diagnostic',e=>console.log('[ipc]',String(e).slice(0,250)));
const events=[];app.on('notification',n=>{events.push(n);});
try {
 if(stage==='baseline'){
  if(report.threadId) throw Error('Test thread already exists; reuse rather than create duplicates');
  const cwd=path.resolve('evidence/test-project');fs.mkdirSync(cwd,{recursive:true});
  await app.start();
  const created=await app.request('thread/start',{cwd,approvalPolicy:'on-request',sandbox:'workspace-write',experimentalRawEvents:false,persistExtendedHistory:true});
  const id=created.thread?.id;if(!id)throw Error('Missing thread id');report.threadId=id;report.cwd=cwd;report.cli=cli;report.createdAt=new Date().toISOString();
  fs.writeFileSync(reportPath,JSON.stringify(report,null,2));
  await app.request('thread/name/set',{threadId:id,name:'CodexRemote 独立验收 2026-11-18'});
  const started=await app.request('turn/start',{threadId:id,input:[{type:'text',text:'This is an isolated CodexRemote compatibility test. Reply with exactly CMR_BASELINE_OK. Do not use tools, edit files, or access the network.'}]});
  console.log('baseline started',id,started.turn?.id);
  await waitFor(()=>events.find(e=>e.method==='turn/completed'&&e.params?.threadId===id),120000);
  const read=await app.request('thread/read',{threadId:id,includeTurns:true});
  report.baseline={ok:read.thread?.turns?.some(t=>t.items?.some(i=>i.type==='agentMessage'&&i.text?.includes('CMR_BASELINE_OK'))),turns:read.thread?.turns?.length};
 } else if(stage==='desktop-read') {
  if(!report.threadId)throw Error('Run baseline first');
  await ipc.start();await waitFor(()=>ipc.ready,10000);
  const c=await ipc.openConversation(report.threadId,'local',15000,true);
  if(!c)throw Error('Desktop has not opened the dedicated test thread');
  report.desktopRead={at:new Date().toISOString(),owner:ipc.hasOwner(report.threadId),uncertain:ipc.isControlStateUncertain(report.threadId),...summary(c)};
  fs.writeFileSync('evidence/test-desktop-state.json',JSON.stringify(c,null,2));
 } else if(stage==='desktop-append') {
  await ipc.start();await waitFor(()=>ipc.ready,10000);
  const id=report.threadId,c=await ipc.openConversation(id,'local',15000,true);if(!c||!ipc.hasOwner(id)||ipc.isControlStateUncertain(id)||conversationIsActive(c))throw Error('Dedicated test thread is not safely idle and owned');
  const clientUserMessageId=randomUUID();report.appendMessageId=clientUserMessageId;
  const result=await ipc.startTurn(id,{threadId:id,input:[{type:'text',text:'Compatibility test second turn. Reply exactly CMR_DESKTOP_APPEND_OK. Do not use tools or edit files.'}],clientUserMessageId});
  report.appendResult=result;console.log('desktop append returned',JSON.stringify(result));
  await waitFor(()=>{const latest=ipc.getConversation(id);return latest&&JSON.stringify(latest).includes('CMR_DESKTOP_APPEND_OK')&&!conversationIsActive(latest);},120000);
  report.desktopAppend={at:new Date().toISOString(),...summary(ipc.getConversation(id))};
 } else if(stage==='desktop-approval-resolve') {
  const id=report.threadId;await ipc.start();await waitFor(()=>ipc.ready,10000);
  const c=await ipc.openConversation(id,'local',15000,true);
  const request=c?.requests?.find(r=>r.method==='item/commandExecution/requestApproval'&&r.params?.reason==='CodexRemote harmless approval transport test'&&r.params?.commandActions?.[0]?.command==='Write-Output CMR_APPROVAL_ONLY');
  if(!request)throw Error('Expected harmless test approval is not pending; refusing any other decision');
  await ipc.resolveApproval(id,request.method,request.id,{decision:'cancel'});
  await waitFor(()=>!conversationIsActive(ipc.getConversation(id)),45000);
  await ipc.updateThreadSettings(id,JSON.parse(fs.readFileSync('evidence/test-permissions-before.json')));
  report.desktopApproval={...report.desktopApproval,resolved:'cancel',pendingAfter:ipc.getConversation(id)?.requests?.length??0,settingsRestored:true};
  report.desktopUi={recovered:true,verifiedAt:new Date().toISOString()};
 } else if(stage==='desktop-approval') {
  await ipc.start();await waitFor(()=>ipc.ready,10000);
  const id=report.threadId,c=await ipc.openConversation(id,'local',15000,true);if(!c||conversationIsActive(c))throw Error('Dedicated thread is not idle');
  const before=c.latestThreadSettings??{};const original=Object.fromEntries(['approvalPolicy','approvalsReviewer','sandboxPolicy','activePermissionProfile'].filter(k=>before[k]!==undefined).map(k=>[k,before[k]]));
  if(!fs.existsSync('evidence/test-permissions-before.json'))fs.writeFileSync('evidence/test-permissions-before.json',JSON.stringify(original,null,2));
  await ipc.updateThreadSettings(id,{activePermissionProfile:{id:':read-only',extends:null},approvalPolicy:'on-request',approvalsReviewer:'user',sandboxPolicy:{type:'readOnly',networkAccess:false}});
  const command='Write-Output CMR_APPROVAL_'+randomUUID().replaceAll('-','');
  await ipc.startTurn(id,{threadId:id,input:[{type:'text',text:`This is a harmless approval transport test. Use exec_command to run the exact PowerShell command ${command} with sandbox_permissions="require_escalated" and justification="CodexRemote harmless approval transport test". Request approval rather than attempting any fallback command. It writes nothing and reads no files. If approval is denied, reply CMR_APPROVAL_DECLINED and stop.`}],clientUserMessageId:randomUUID()});
  const pending=await waitFor(()=>ipc.getConversation(id)?.requests?.length?ipc.getConversation(id).requests:null,60000);
  fs.writeFileSync('evidence/test-approval-request.json',JSON.stringify(pending,null,2));
  console.log('approval captured',JSON.stringify(pending));
  report.desktopApproval={at:new Date().toISOString(),captured:true};
  const request=pending.find(r=>r.method==='item/commandExecution/requestApproval'&&r.params?.reason==='CodexRemote harmless approval transport test'&&r.params?.commandActions?.[0]?.command===command);
  if(!request)throw Error('Refuse an unexpected test approval');
  await ipc.resolveApproval(id,request.method,request.id,{decision:'cancel'});
  await waitFor(()=>!conversationIsActive(ipc.getConversation(id)),45000);
  await ipc.updateThreadSettings(id,JSON.parse(fs.readFileSync('evidence/test-permissions-before.json')));
  report.desktopApproval={...report.desktopApproval,resolved:'cancel',pendingAfter:ipc.getConversation(id)?.requests?.length??0,settingsRestored:true};
  report.desktopUi={recovered:true,verifiedAt:new Date().toISOString()};
 } else if(stage==='restore-test') {
  const id=report.threadId;if(id!=='01a1ede6-6536-7103-a66e-749158d43081')throw Error('Unexpected test thread');
  await app.start();await app.request('thread/unarchive',{threadId:id});
  await ipc.start();await waitFor(()=>ipc.ready,10000);
  ipc.write({type:'broadcast',method:'thread-unarchived',version:1,params:{conversationId:id,hostId:'local'}});
  report.cacheRepair={at:new Date().toISOString(),archivedByDesktopAndRestored:true};
 } else if(stage==='repair-test-cache') {
  const id=report.threadId;if(id!=='01a1ede6-6536-7103-a66e-749158d43081')throw Error('Refuse repair outside the dedicated test thread');
  await ipc.start();await waitFor(()=>ipc.ready,10000);
  const c=await ipc.openConversation(id,'local',15000,true);if(c&&conversationIsActive(c))throw Error('Test thread is active');
  await app.start();const before=await app.request('thread/read',{threadId:id,includeTurns:true});
  fs.writeFileSync('evidence/test-thread-before-cache-repair.json',JSON.stringify(before,null,2));
  await app.request('thread/archive',{threadId:id});
  ipc.write({type:'broadcast',method:'thread-archived',version:2,params:{conversationId:id,hostId:'local'}});
  await sleep(1500);
  await app.request('thread/unarchive',{threadId:id});
  ipc.write({type:'broadcast',method:'thread-unarchived',version:1,params:{conversationId:id,hostId:'local'}});
  report.cacheRepair={at:new Date().toISOString(),archivedAndRestored:true};
 } else if(stage==='desktop-steer-interrupt') {
  await ipc.start();await waitFor(()=>ipc.ready,10000);
  const id=report.threadId,c=await ipc.openConversation(id,'local',15000,true);if(!c||!ipc.hasOwner(id)||ipc.isControlStateUncertain(id)||conversationIsActive(c))throw Error('Dedicated test thread is not safely idle and owned');
  report.steerStart=await ipc.startTurn(id,{threadId:id,input:[{type:'text',text:'Isolated streaming test: output integers from 1 through 100000, one per line. Do not use tools.'}],clientUserMessageId:randomUUID()});console.log('steer test started');
  await waitFor(()=>conversationIsActive(ipc.getConversation(id)),10000);
  report.steerResult=await ipc.steerTurn(id,{threadId:id,input:[{type:'text',text:'Replace the previous request: stop listing numbers and reply exactly CMR_STEER_OK. Do not use tools.'}],clientUserMessageId:randomUUID()});
  await waitFor(()=>!conversationIsActive(ipc.getConversation(id)),60000);
  report.desktopSteer={ok:JSON.stringify(ipc.getConversation(id)?.turns).includes('CMR_STEER_OK'),...summary(ipc.getConversation(id))};
  await ipc.startTurn(id,{threadId:id,input:[{type:'text',text:'Isolated interrupt test: output integers from 1 through 100000, one per line. Do not use tools.'}],clientUserMessageId:randomUUID()});
  await waitFor(()=>conversationIsActive(ipc.getConversation(id)),10000);
  report.interruptResult=await ipc.interruptTurn(id);
  await waitFor(()=>!conversationIsActive(ipc.getConversation(id)),15000);
  report.desktopInterrupt={at:new Date().toISOString(),...summary(ipc.getConversation(id))};
 } else throw Error('Unknown validation stage');
} catch(e){report.lastError={stage,at:new Date().toISOString(),message:String(e),stack:e.stack};process.exitCode=1;console.error(e);if(report.threadId&&ipc.ready)fs.writeFileSync('evidence/test-desktop-error-state.json',JSON.stringify(ipc.getConversation(report.threadId),null,2));}
finally{fs.writeFileSync(reportPath,JSON.stringify(report,null,2));await ipc.stop();await app.stop();console.log(JSON.stringify(report,null,2));}
process.exit(process.exitCode??0);
