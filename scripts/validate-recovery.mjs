import fs from 'node:fs';
import {randomUUID}from'node:crypto';
import WebSocket from 'ws';
const settings=JSON.parse(fs.readFileSync('deploy/windows/private/settings.json'));
const threadId=JSON.parse(fs.readFileSync('evidence/local-control.json')).threadId;
if(threadId!=='01a1ede6-6536-7103-a66e-749158d43081')throw Error('Only operate the dedicated test thread');
const filename='evidence/recovery-validation.json',mode=process.argv[2]??'submit';
const record=fs.existsSync(filename)?JSON.parse(fs.readFileSync(filename)):{};
const connect=async()=>{
 const ws=new WebSocket('wss://codex.hitlee.de5.net/ws',['codex-mobile-v1','token.'+Buffer.from(settings.token).toString('base64url')],{origin:'https://localhost',handshakeTimeout:10000});
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Welcome timed out')),15000);ws.once('error',reject);ws.on('message',b=>{if(JSON.parse(b).type==='welcome'){clearTimeout(timer);resolve();}});});
 const request=message=>new Promise((resolve,reject)=>{
  const requestId=randomUUID(),timer=setTimeout(()=>{ws.off('message',listener);reject(Error('Request timed out: '+message.type));},25000);
  const listener=raw=>{const m=JSON.parse(raw);if(m.requestId===requestId){clearTimeout(timer);ws.off('message',listener);resolve(m);}};
  ws.on('message',listener);ws.send(JSON.stringify({...message,requestId}));
 });
 return {ws,request};
};
let client;
try{
 client=await connect();await client.request({type:'thread.open',threadId});
 if(mode==='submit'){
  if(record.message)throw Error('Do not repeat the initial submission stage');
  record.message={type:'turn.start',threadId,text:'Reply exactly CMR_RESTART_ONCE. Do not use tools or edit files.',clientUserMessageId:randomUUID()};
  fs.writeFileSync(filename,JSON.stringify(record,null,2));
  const first=await client.request(record.message),second=await client.request(record.message);
  if(first.type==='error'||second.type==='error')throw Error(JSON.stringify({first,second}));
  const id=m=>m.turn?.turn?.id??m.turn?.id??m.turn?.turnId;
  record.initial={type:first.type,turnId:id(first),sameConnectionDuplicatePrevented:id(first)===id(second)};
  client.ws.close();client=await connect();const third=await client.request(record.message);
  record.initial.reconnectDuplicatePrevented=id(first)===id(third);
  if(!record.initial.turnId||!record.initial.sameConnectionDuplicatePrevented||!record.initial.reconnectDuplicatePrevented)throw Error('Duplicate prevention failed');
 }else if(mode==='verify-restart'){
  if(!record.message)throw Error('Run submission before restarting Bridge');
  const duplicate=await client.request(record.message);
  if(duplicate.type!=='error'||duplicate.code!=='submission_state_unknown')throw Error('Expected durable refusal: '+JSON.stringify(duplicate));
  const history=await client.request({type:'thread.open',threadId});
  const thread=history.thread?.thread??history.thread;
  const copies=(thread?.turns??[]).filter(t=>(t.items??[]).some(i=>i.type==='userMessage'&&i.clientId===record.message.clientUserMessageId));
  if(copies.length!==1)throw Error('Expected exactly one submitted user message; found '+copies.length);
  record.afterRestart={at:new Date().toISOString(),code:duplicate.code,messageCopies:copies.length};
 }else throw Error('Unknown mode');
}catch(e){record.error={mode,message:String(e)};process.exitCode=1;}
finally{client?.ws.close();fs.writeFileSync(filename,JSON.stringify(record,null,2));console.log(JSON.stringify({initial:record.initial,afterRestart:record.afterRestart,error:record.error},null,2));}
process.exit(process.exitCode??0);
