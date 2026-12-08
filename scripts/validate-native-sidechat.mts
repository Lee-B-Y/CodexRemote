import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AppServerBridge} from '../apps/server/src/app-server-bridge.ts';
import {DesktopIpcBridge,canonicalTurns} from '../apps/server/src/desktop-ipc-bridge.ts';
import {loadConfig,buildCodexEnvironment} from '../apps/server/src/config.ts';
import {createDesktopSideChat,SideChatCreationStore,verifySideChatHandoff,SIDECHAT_DEVELOPER_INSTRUCTIONS} from '../apps/server/src/sidechat-creation.ts';

const file=resolve('evidence/native-sidechat-acceptance.json');
const phase=process.argv[2];
if(!['create','resume','verify'].includes(phase??''))throw Error('Choose create once, resume an existing creation, or read-only verify.');
if(phase==='create'&&existsSync(file))throw Error('Already attempted: inspect evidence; never create again.');
const feasibility=JSON.parse(await fs.readFile(resolve('evidence/native-sidechat-feasibility.json'),'utf8'));
const report:any=phase==='create'?{startedAt:new Date().toISOString(),parentId:feasibility.parentId,clientRequestId:randomUUID(),modelRequests:0}:JSON.parse(await fs.readFile(file,'utf8'));
if(report.parentId!=='01a1f810-35c2-7f52-a25c-2185875bec4b')throw Error('Only the isolated empty probe parent is allowed.');
const save=()=>fs.writeFile(file,JSON.stringify(report,null,2));
await save();
const config=loadConfig({...process.env,CMR_TOKEN:randomUUID()+randomUUID(),CMR_STATE_DIRECTORY:resolve('evidence/native-sidechat-acceptance-state'),CODEX_HOME:'C:\\Users\\Lee\\.codex'});
const helper=new AppServerBridge({codexBin:config.codexBin,codexArgs:config.codexArgs,env:buildCodexEnvironment(config.codexHome),expectedCodexHome:config.codexHome});
const ipc=new DesktopIpcBridge(true);
const wait=async(fn:()=>boolean,ms=15000)=>{const until=Date.now()+ms;while(Date.now()<until){if(fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Condition timed out');};
try{
 await helper.start();
 const store=await SideChatCreationStore.create(resolve('evidence/native-sidechat-acceptance-state/sidechat-creations.json'));
 if(phase!=='verify'){
  report.createAttemptedAt??=new Date().toISOString();await save();
  const result=await createDesktopSideChat(config,report.parentId,report.clientRequestId,store,{request:helper.request.bind(helper),onChild:thread=>{report.childId=thread.id;}});
  report.result=result;report.childId=result.thread.id;report.writerExited=store.findRequest(report.clientRequestId)?.exitConfirmed;await save();
 }
 if(!report.childId||!report.result)throw Error('No confirmed child result; use resume with the same identity.');
 const items:any=await helper.request('thread/items/list',{threadId:report.childId,limit:100,sortDirection:'asc'});
 report.itemsBeforeAdoption=items;
 const itemText=JSON.stringify(items);
 report.boundaryPersisted=itemText.includes(`CodexRemote creation identity: ${store.findRequest(report.clientRequestId)?.createId}`);
 report.developerInstructionsPersisted=itemText.includes(SIDECHAT_DEVELOPER_INSTRUCTIONS.slice(0,100));
 // Injected reference items are intentionally absent from user-visible item
 // projections. Inspect only this isolated child's exact acknowledged rollout.
 const rollout=String(report.result.thread.path??'');
 if(!rollout.startsWith(config.codexHome+'\\sessions\\')||!rollout.endsWith(report.childId+'.jsonl'))throw Error('Unexpected isolated rollout path');
 const records=(await fs.readFile(rollout,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 report.boundaryPersisted=records.some(entry=>entry.type==='response_item'&&entry.payload?.role==='user'&&JSON.stringify(entry.payload).includes(`CodexRemote creation identity: ${store.findRequest(report.clientRequestId)?.createId}`));
 report.developerInstructionsPersisted=records.some(entry=>entry.type==='response_item'&&entry.payload?.role==='developer'&&entry.payload.content?.some((part:any)=>part.text===SIDECHAT_DEVELOPER_INSTRUCTIONS));
 report.visibleItemCount=items.data?.length??0;
 await helper.stopAndWait();
 await ipc.start();await wait(()=>ipc.ready);
 let adopted=await ipc.adoptConversation(report.childId,15000);
 report.inheritedPermissionsAfterAdoption=verifySideChatHandoff(report.result,adopted);
 if(phase!=='verify'&&!report.inheritedPermissionsAfterAdoption){
  const safety=report.result.safety;
  await ipc.updateThreadSettings(report.childId,{sandboxPolicy:safety.sandbox,approvalPolicy:safety.approvalPolicy,approvalsReviewer:safety.approvalsReviewer,
   ...(safety.model?{model:safety.model}:{}),...(safety.reasoningEffort?{effort:safety.reasoningEffort}:{})});
  await wait(()=>verifySideChatHandoff(report.result,ipc.getConversation(report.childId)),5000);
  adopted=ipc.getConversation(report.childId);
 }
 report.desktopOwned=ipc.hasOwner(report.childId);
 report.permissionsVerified=verifySideChatHandoff(report.result,adopted);
 report.desktopMetadata=adopted?Object.fromEntries(['id','attachedToThreadId','historyMode','currentPermissions','latestThreadSettings','latestModel','latestReasoningEffort'].filter(key=>adopted![key]!==undefined).map(key=>[key,adopted![key]])):null;
 report.desktopItems=canonicalTurns(adopted??{}).flatMap(turn=>Array.isArray(turn.items)?turn.items:[]);
 report.ok=report.writerExited&&report.boundaryPersisted&&report.developerInstructionsPersisted&&report.desktopOwned&&report.permissionsVerified;
 if(!report.ok)throw Error('Native side-chat acceptance assertions failed.');
 delete report.error;
}catch(error){report.error=String(error);process.exitCode=1;}
finally{await helper.stopAndWait();await ipc.stop();report.finishedAt=new Date().toISOString();await save();console.log(JSON.stringify({ok:report.ok,childId:report.childId,error:report.error,boundaryPersisted:report.boundaryPersisted,developerInstructionsPersisted:report.developerInstructionsPersisted,desktopOwned:report.desktopOwned,permissionsVerified:report.permissionsVerified}));}
