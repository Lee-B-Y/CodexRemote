import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppServerBridge } from '../apps/server/src/app-server-bridge.ts';
import { DesktopIpcBridge } from '../apps/server/src/desktop-ipc-bridge.ts';

// Feasibility only: isolated empty parent and attached child, never a model turn.
const filename=resolve('evidence/native-sidechat-feasibility.json');
if(process.argv[2]!=='create')throw Error('Use create once; inspect the saved record afterwards.');
if(existsSync(filename))throw Error('Feasibility already attempted; inspect its record, do not recreate.');
const codexBin=process.env.CODEX_BIN;
if(!codexBin)throw Error('Set CODEX_BIN to the current Desktop resources CLI.');
const env={...process.env,CODEX_HOME:'C:\\Users\\Lee\\.codex'};
const makeBridge=()=>new AppServerBridge({codexBin,env,expectedCodexHome:env.CODEX_HOME,requestTimeoutMs:20000});
const report:any={startedAt:new Date().toISOString(),modelRequests:0,steps:[]};
const save=()=>fs.writeFile(filename,JSON.stringify(report,null,2));
await save();
let bridge=makeBridge();
const ipc=new DesktopIpcBridge(true);
try{
  await bridge.start();
  const cwd=resolve('evidence/sidechat-feasibility-project');await fs.mkdir(cwd,{recursive:true});
  report.steps.push('parent-create-attempted');await save();
  const parent:any=await bridge.request('thread/start',{cwd,historyMode:'paginated',threadSource:'codex-mobile-remote-desktop',sandbox:'read-only',approvalPolicy:'on-request'});
  report.parentId=parent.thread.id;report.parentHistoryMode=parent.thread.historyMode;await save();
  await bridge.request('thread/name/set',{threadId:report.parentId,name:'CodexRemote 侧聊可行性验证 2026-11-20'});
  report.steps.push('attached-fork-attempted');await save();
  const child:any=await bridge.request('thread/fork',{threadId:report.parentId,attachToSource:true,excludeTurns:true,threadSource:'user',sandbox:'read-only'});
  report.childId=child.thread.id;report.attachedToThreadId=child.thread.attachedToThreadId;await save();
  await bridge.request('thread/name/set',{threadId:report.childId,name:'侧聊可行性验证（无模型请求）'});
  await bridge.stopAndWait();
  bridge=makeBridge();await bridge.start();
  const listed:any=await bridge.request('thread/list',{attachedToThreadId:report.parentId,useStateDbOnly:true,limit:100});
  report.persistedAfterProcessExit=listed.data.some((thread:any)=>thread.id===report.childId&&thread.attachedToThreadId===report.parentId);
  await bridge.stopAndWait();
  await ipc.start();
  const until=Date.now()+10000;while(!ipc.ready&&Date.now()<until)await new Promise(r=>setTimeout(r,100));
  const adopted=await ipc.adoptConversation(report.childId,15000);
  report.desktopOwned=ipc.hasOwner(report.childId);
  report.desktopMetadata=adopted?Object.fromEntries(['id','ephemeral','sideConversation','attachedToThreadId','forkedFromId','sideConversationParentNavigationPath','historyMode'].filter(key=>adopted[key]!==undefined).map(key=>[key,adopted[key]])):null;
  report.ok=report.attachedToThreadId===report.parentId&&report.persistedAfterProcessExit&&report.desktopOwned;
  if(!report.ok)process.exitCode=1;
}catch(error){report.error=String(error);process.exitCode=1;}
finally{await bridge.stopAndWait();await ipc.stop();report.finishedAt=new Date().toISOString();await save();console.log(JSON.stringify(report,null,2));}
