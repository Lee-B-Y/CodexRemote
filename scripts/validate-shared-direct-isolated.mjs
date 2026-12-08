import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { pathToFileURL } from 'node:url';

// Hermetic protocol acceptance. Real current CLI and gateway, fake local model,
// separate CODEX_HOME. Never reads user auth or controls a real Desktop thread.
const binary=process.env.CODEX_TEST_BIN;
if(!binary||!path.isAbsolute(binary)||!fs.existsSync(binary))throw Error('Set CODEX_TEST_BIN to current Desktop resources/codex.exe');
const build=path.resolve(process.env.CMR_TEST_BUILD ?? 'apps/server/dist');
const [{AppServerBridge},{MobileGateway},{SubmissionLedger},{loadConfig}]=await Promise.all(
 ['app-server-bridge','gateway','submission-ledger','config'].map(name=>import(pathToFileURL(path.join(build,name+'.js')))),
);
const directory=path.resolve('evidence','shared-direct-isolated-'+randomUUID());
const home=path.join(directory,'home'),project=path.join(directory,'project');
fs.mkdirSync(home,{recursive:true});fs.mkdirSync(project);
const report={directory,binary,startedAt:new Date().toISOString(),checks:{},modelRequests:0};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let fakeReached;const reached=new Promise(r=>{fakeReached=r;});
let releaseReply;const replyGate=new Promise(r=>{releaseReply=r;});
let desktopReached;const desktopStarted=new Promise(r=>{desktopReached=r;});
let releaseDesktopReply;const desktopReplyGate=new Promise(r=>{releaseDesktopReply=r;});
const provider=createServer(async(req,res)=>{
 if(req.url!=='/v1/responses'){res.writeHead(404);res.end();return;}
 let body='';for await(const part of req)body+=part;
 if(report.phase==='desktop'){
   report.desktopModelRequests=(report.desktopModelRequests??0)+1;
   desktopReached();
   await desktopReplyGate;
 } else if(report.phase==='mobile'){
   report.modelRequests++;report.modelRequestPaths??=[];report.modelRequestPaths.push(req.url);
   report.modelRequestContainsMarker=body.includes('CMR_SHARED_DIRECT_SINGLE_EXECUTION');
   fakeReached();
   await replyGate;
 }
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});
 const emit=(type,value)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...value})}\n\n`);
 const message={type:'message',id:'msg_test',role:'assistant',status:'completed',content:[{type:'output_text',text:'CMR_SHARED_DIRECT_OK',annotations:[]}]};
 emit('response.created',{response:{id:'resp_test',object:'response',status:'in_progress',output:[]}});
 emit('response.output_item.added',{output_index:0,item:{...message,status:'in_progress',content:[]}});
 emit('response.output_text.delta',{item_id:'msg_test',output_index:0,content_index:0,delta:'CMR_SHARED_DIRECT_OK'});
 emit('response.output_item.done',{output_index:0,item:message});
 emit('response.completed',{response:{id:'resp_test',object:'response',status:'completed',output:[message],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}});res.end();
});
async function listen(server){await new Promise((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',done);});return server.address().port;}
const modelPort=await listen(provider);
fs.writeFileSync(path.join(home,'config.toml'),`model = "gpt-5.1-codex"\nmodel_provider = "isolated"\nmodel_reasoning_effort = "low"\n[model_providers.isolated]\nname = "isolated loopback fixture"\nbase_url = "http://127.0.0.1:${modelPort}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`);
const reserve=createServer();const ownerPort=await listen(reserve);await new Promise(r=>reserve.close(r));
const ownerUrl=`ws://127.0.0.1:${ownerPort}`;
let diagnostic='', owner, ownerExit;
function startOwner(){
 owner=spawn(binary,['app-server','--listen',ownerUrl],{cwd:project,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,CODEX_HOME:home,CODEX_SQLITE_HOME:path.join(home,'sqlite'),CODEX_APP_SERVER_WS_URL:undefined,CMR_APP_SERVER_WS_URL:undefined,OPENAI_API_KEY:undefined,CODEX_API_KEY:undefined}});
 owner.stderr.on('data',b=>{diagnostic=(diagnostic+b).slice(-10000);});owner.stdout.resume();
 ownerExit=new Promise(r=>owner.once('exit',(code,signal)=>{report.ownerExit={code,signal};r();}));
}
async function stopOwner(){
 if(owner&&owner.exitCode===null&&owner.signalCode===null)owner.kill('SIGTERM');
 if(ownerExit)await ownerExit;
}
const sockets=[];let bridge,gateway,http;
async function rpcClient(){
 let socket;const until=Date.now()+15000;
 while(!socket){const candidate=new WebSocket(ownerUrl);try{await new Promise((done,fail)=>{candidate.once('open',done);candidate.once('error',fail);});socket=candidate;}catch(e){candidate.terminate();if(Date.now()>until)throw e;await sleep(100);}}
 sockets.push(socket);let next=1;const pending=new Map();const notifications=[];
 socket.on('message',raw=>{const m=JSON.parse(String(raw));if(m.method){notifications.push(m);return;}const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.fail(Error(JSON.stringify(m.error))):p.done(m.result);}});
 const rpc=(method,params={})=>new Promise((done,fail)=>{const id=next++;const timer=setTimeout(()=>{pending.delete(id);fail(Error(method+' timeout'));},15000);pending.set(id,{done:v=>{clearTimeout(timer);done(v);},fail:e=>{clearTimeout(timer);fail(e);}});socket.send(JSON.stringify({id,method,params}));});
 await rpc('initialize',{clientInfo:{name:'isolated-desktop-standin',version:'1'},capabilities:{experimentalApi:true}});socket.send(JSON.stringify({method:'initialized'}));
 return{socket,rpc,notifications};
}
const token=randomUUID()+randomUUID();let mobileUrl;
async function startGateway(){
 const config=loadConfig({CMR_TOKEN:token,CODEX_HOME:home,CODEX_BIN:binary,CMR_STATE_DIRECTORY:path.join(directory,'state'),CMR_APP_SERVER_WS_URL:ownerUrl,CMR_SHARED_DIRECT_CONTROL:'1'});
 bridge=new AppServerBridge({codexBin:binary,websocketUrl:ownerUrl,expectedCodexHome:home});await bridge.start();
 const ledger=await SubmissionLedger.create(path.join(directory,'state','submissions.json'));
 gateway=new MobileGateway(bridge,config,undefined,undefined,undefined,ledger);
 http=createServer();http.on('upgrade',(req,sock,head)=>gateway.handleUpgrade(req,sock,head));mobileUrl=`ws://127.0.0.1:${await listen(http)}/ws`;
}
async function stopGateway(){gateway?.close();await bridge?.stopAndWait();if(http)await new Promise(r=>http.close(r));}
async function mobile(){const ws=new WebSocket(mobileUrl,['codex-mobile-v1','token.'+Buffer.from(token).toString('base64url')]);sockets.push(ws);const messages=[];ws.on('message',raw=>messages.push(JSON.parse(String(raw))));await new Promise((done,fail)=>{ws.once('open',done);ws.once('error',fail);});return{ws,messages};}
async function until(predicate,label){const end=Date.now()+20000;while(!predicate()){if(Date.now()>end)throw Error('Timeout: '+label);await sleep(30);}}
try{
 report.phase='seed';
 startOwner();
 const seed=await rpcClient();
 const parent=await seed.rpc('thread/start',{cwd:project,historyMode:'paginated',sandbox:'read-only',approvalPolicy:'never',ephemeral:false});
 const id=parent.thread.id;report.threadId=id;
 await seed.rpc('thread/name/set',{threadId:id,name:'Isolated historical main thread acceptance'});
 await seed.rpc('turn/start',{threadId:id,input:[{type:'text',text:'CMR_HISTORY_SEED',text_elements:[]}]});
 await until(()=>seed.notifications.some(m=>m.method==='turn/completed'),'seed turn persisted');
 seed.socket.terminate();
 await stopOwner();
 report.phase='mobile';
 startOwner();
 const desktop=await rpcClient();
 const initiallyLoaded=await desktop.rpc('thread/loaded/list');
 report.checks.initiallyUnloaded=!initiallyLoaded.data.includes(id);
 if(!report.checks.initiallyUnloaded)throw Error('Fixture unexpectedly loaded');
 await startGateway();const first=await mobile();const identity=randomUUID();report.clientUserMessageId=identity;
 first.ws.send(JSON.stringify({type:'thread.open',requestId:'history-only',threadId:id}));
 await until(()=>first.messages.some(m=>m.requestId==='history-only'),'history-only read');
 report.checks.historyReadWithoutLoading=first.messages.find(m=>m.requestId==='history-only').type==='thread'
   && !(await desktop.rpc('thread/loaded/list')).data.includes(id);
 if(!report.checks.historyReadWithoutLoading)throw Error('Viewing history loaded the fixture');
 const request={type:'turn.start',requestId:'first',threadId:id,clientUserMessageId:identity,text:'CMR_SHARED_DIRECT_SINGLE_EXECUTION',deliveryMode:'auto'};
 first.ws.send(JSON.stringify(request));
 let modelTimer;
 try { await Promise.race([reached,new Promise((_,reject)=>{modelTimer=setTimeout(()=>reject(Error('Fake provider not reached: '+JSON.stringify(first.messages))),15000);})]); }
 finally { clearTimeout(modelTimer); }
 first.ws.terminate();
 const second=await mobile();second.ws.send(JSON.stringify({...request,requestId:'reconnect'}));
 await until(()=>second.messages.some(m=>m.requestId==='reconnect'),'reconnect receipt');
 const ack=second.messages.find(m=>m.requestId==='reconnect');if(ack.type!=='turn.started')throw Error('Reconnect receipt: '+JSON.stringify(ack));
 const attached=await desktop.rpc('thread/resume',{threadId:id,excludeTurns:true});
 report.checks.desktopOpenedOriginal=attached.thread.id===id&&attached.thread.status.type==='active';
 second.ws.send(JSON.stringify({...request,requestId:'busy',clientUserMessageId:randomUUID(),text:'CMR_MUST_NOT_START_WHILE_BUSY'}));
 await until(()=>second.messages.some(m=>m.requestId==='busy'),'busy rejection');
 report.checks.busyRejection=second.messages.find(m=>m.requestId==='busy').code;
 releaseReply();
 await until(()=>desktop.notifications.some(m=>m.method==='turn/completed'),'desktop peer completion');
 const read=await desktop.rpc('thread/turns/list',{threadId:id,limit:20,sortDirection:'desc',itemsView:'full'});
 report.checks.completedTurns=read.data.filter(t=>t.status==='completed').length;
 const sentTurn=read.data.find(t=>JSON.stringify(t).includes('CMR_SHARED_DIRECT_SINGLE_EXECUTION'));
 report.checks.assistantReply=JSON.stringify(sentTurn).includes('CMR_SHARED_DIRECT_OK');
 report.checks.singleUserMarker=(JSON.stringify(read).match(/CMR_SHARED_DIRECT_SINGLE_EXECUTION/g)??[]).length===1;
 second.ws.terminate();await sleep(100);await stopGateway();await startGateway();
 const third=await mobile();third.ws.send(JSON.stringify({...request,requestId:'after-bridge-restart'}));
 await until(()=>third.messages.some(m=>m.requestId==='after-bridge-restart'),'durable replay refusal');
 report.checks.durableReplayCode=third.messages.find(m=>m.requestId==='after-bridge-restart').code;
 report.checks.ownerSurvivedBridgeRestart=Boolean((await desktop.rpc('thread/read',{threadId:id,includeTurns:false})).thread);
 report.phase='desktop';
 await desktop.rpc('turn/start',{threadId:id,input:[{type:'text',text:'CMR_DESKTOP_BUSY_FIXTURE',text_elements:[]}]});
 let desktopTimer;
 try{await Promise.race([desktopStarted,new Promise((_,reject)=>{desktopTimer=setTimeout(()=>reject(Error('Desktop fixture did not start')),15000);})]);}
 finally{clearTimeout(desktopTimer);}
 third.ws.send(JSON.stringify({...request,requestId:'desktop-busy',clientUserMessageId:randomUUID(),text:'CMR_MUST_NOT_START_WHILE_DESKTOP_BUSY'}));
 await until(()=>third.messages.some(m=>m.requestId==='desktop-busy'),'desktop busy rejection');
 report.checks.desktopBusyRejection=third.messages.find(m=>m.requestId==='desktop-busy').code;
 releaseDesktopReply();
 await until(()=>desktop.notifications.filter(m=>m.method==='turn/completed').length===2,'desktop fixture completed');
 const finalHistory=await desktop.rpc('thread/turns/list',{threadId:id,limit:20,sortDirection:'desc',itemsView:'full'});
 report.checks.noBusyInput=!JSON.stringify(finalHistory).includes('CMR_MUST_NOT_START_WHILE');
 if(!report.checks.desktopOpenedOriginal||report.checks.busyRejection!=='shared_thread_busy_before_send'||report.checks.desktopBusyRejection!=='shared_thread_busy_before_send'||!report.checks.noBusyInput||report.checks.completedTurns!==2||!report.checks.assistantReply||!report.checks.singleUserMarker||report.checks.durableReplayCode!=='submission_state_unknown'||report.modelRequests!==1||report.desktopModelRequests!==1)throw Error('Acceptance assertions failed');
 report.ok=true;
}catch(error){report.ok=false;report.error=String(error);process.exitCode=1;}
finally{releaseReply();releaseDesktopReply();for(const s of sockets)s.terminate();await sleep(50);await stopGateway();await stopOwner();await new Promise(r=>provider.close(r));report.finishedAt=new Date().toISOString();report.diagnostic=diagnostic;fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
