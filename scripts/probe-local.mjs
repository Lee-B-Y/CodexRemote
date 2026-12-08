import fs from 'node:fs';
import { AppServerBridge } from '../apps/server/dist/app-server-bridge.js';
import { DesktopIpcBridge } from '../apps/server/dist/desktop-ipc-bridge.js';
const home='C:\\Users\\Lee\\.codex';
const cli=process.env.CODEX_BIN;
if(!cli) throw new Error('CODEX_BIN must be the Desktop resources/codex.exe');
const app=new AppServerBridge({codexBin:cli,env:{...process.env,CODEX_HOME:home},expectedCodexHome:home,requestTimeoutMs:20000});
const ipc=new DesktopIpcBridge(true);
const result={at:new Date().toISOString(),diagnostics:[],ipcEvents:[]};
app.on('diagnostic',s=>{if(/error|fail/i.test(String(s)))result.diagnostics.push(String(s).slice(0,400));});
ipc.on('diagnostic',e=>result.diagnostics.push(String(e).slice(0,400)));
ipc.on('ready',()=>{result.ipcReady=true;});
// Probe observes transport metadata only, never issues a turn/control request.
const handle=ipc.handleFrame.bind(ipc);
ipc.handleFrame=f=>{if(f.method)result.ipcEvents.push({type:f.type,method:f.method,version:f.version,conversationId:f.params?.conversationId,paramsKeys:Object.keys(f.params??{})});
 if(f.method==='thread-stream-state-changed'){
  const c=f.params?.change,s=c?.conversationState,h=s?.turnHistory;
  result.wireShape??={};result.wireShape[c?.type]={version:f.version,changeKeys:Object.keys(c??{}),stateKeys:Object.keys(s??{}),historyKeys:Object.keys(h??{}),historyInnerKeys:Object.keys(h?.history??{}),runtime:s?.threadRuntimeStatus,patchPaths:c?.patches?.slice(0,5).map(p=>({op:p.op,path:p.path})),firstEntityKeys:Object.keys(Object.values(h?.history?.entitiesByKey??{})[0]??{})};
 }handle(f);};
try{
 await Promise.all([app.start(),ipc.start()]);result.appReady=app.ready;
 const list=await app.request('thread/list',{limit:10,archived:false});
 result.threads={count:list.data?.length,nextCursor:!!list.nextCursor,examples:list.data?.slice(0,3).map(t=>({id:t.id,cwd:t.cwd,status:t.status,source:t.source}))};
 await new Promise(r=>setTimeout(r,5000));
 result.ipcReady=ipc.ready;
 result.followed=[...ipc.follows.keys()];
}catch(e){result.error=String(e);}finally{
 await ipc.stop();await app.stop();fs.mkdirSync('evidence',{recursive:true});fs.writeFileSync('evidence/local-probe.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}
process.exit(result.error?1:0);
