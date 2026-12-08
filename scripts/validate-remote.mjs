import fs from 'node:fs';
import WebSocket from 'ws';
const settings=JSON.parse(fs.readFileSync('deploy/windows/private/settings.json'));
const local=JSON.parse(fs.readFileSync('evidence/local-control.json'));
const url='wss://codex.hitlee.de5.net/ws',wire='codex-mobile-v1';
const report={at:new Date().toISOString(),checks:{}};
const token=t=>'token.'+Buffer.from(t).toString('base64url');
async function rejected(name,protocols,origin){
 report.checks[name]=await new Promise((resolve,reject)=>{
  const ws=new WebSocket(url,protocols,{origin,handshakeTimeout:10000});
  ws.on('unexpected-response',(_,response)=>{response.resume();resolve(response.statusCode);ws.terminate();});
  ws.on('open',()=>{ws.close();reject(Error(name+' unexpectedly accepted'));});ws.on('error',error=>{if(!error.message.includes('closed before'))reject(error);});
 });
 const allowed=name==='wrongOrigin'?[401,403]:[401];
 if(!allowed.includes(report.checks[name]))throw Error(name+' expected '+allowed.join('/'));
}
try{
 await rejected('missingToken',[wire],'https://localhost');
 await rejected('wrongToken',[wire,token('wrong-token-value')],'https://localhost');
 await rejected('wrongOrigin',[wire,token(settings.token)],'https://untrusted.invalid');
 await new Promise((resolve,reject)=>{
  const ws=new WebSocket(url,[wire,token(settings.token)],{origin:'https://localhost',handshakeTimeout:10000});
  const timer=setTimeout(()=>{ws.terminate();reject(Error('Remote read validation timed out'));},30000);
  ws.on('error',reject);
  ws.on('message',raw=>{for(const message of [JSON.parse(raw)]){
   if(message.type==='welcome'){
    report.checks.welcome={codexReady:message.codexReady,protocol:ws.protocol};
    ws.send(JSON.stringify({type:'threads.list',requestId:'validate-list'}));
    ws.send(JSON.stringify({type:'thread.open',requestId:'validate-open',threadId:local.threadId,historyLimit:20}));
   }
   if(message.type==='error'&&message.requestId?.startsWith('validate-')){clearTimeout(timer);ws.close();reject(Error(message.code+': '+message.message));}
   if(message.requestId==='validate-list')report.checks.list={type:message.type,count:message.threads?.length??message.data?.length};
   if(message.requestId==='validate-open'){
    const thread=message.thread?.thread??message.thread;
    report.checks.history={type:message.type,id:thread?.id,turns:thread?.turns?.length};
   }
   if(report.checks.list&&report.checks.history){clearTimeout(timer);ws.close();resolve();}
  }});
 });
}catch(e){report.error=String(e);process.exitCode=1;}
fs.writeFileSync('evidence/remote-validation.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
process.exit(process.exitCode??0);
