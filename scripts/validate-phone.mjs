import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';

// Read only: identify the session created from the physical S25 and verify its history.
const settings=JSON.parse(fs.readFileSync('deploy/windows/private/settings.json'));
const ws=new WebSocket('wss://codex.hitlee.de5.net/ws',[
  'codex-mobile-v1','token.'+Buffer.from(settings.token).toString('base64url')
],{origin:'https://localhost',handshakeTimeout:10000});
const timeout=setTimeout(()=>{console.error('Phone validation timed out');process.exit(1);},35000);
const pending=new Map();
const request=message=>new Promise((resolve,reject)=>{
  const requestId=randomUUID();pending.set(requestId,{resolve,reject});
  ws.send(JSON.stringify({...message,requestId}));
});
ws.on('message',raw=>{
  const value=JSON.parse(raw);const item=pending.get(value.requestId);
  if(item){pending.delete(value.requestId);value.type==='error'?item.reject(Error(value.message)):item.resolve(value);}
});
ws.on('error',error=>{console.error(error.message);process.exit(1);});
await new Promise(resolve=>ws.on('message',raw=>{if(JSON.parse(raw).type==='welcome')resolve();}));
try{
  const listing=await request({type:'threads.list'});
  const target='D:/MayEverying/sub2api/mobile/CodexRemote/evidence/test-project';
  const candidates=listing.threads.filter(t=>t.cwd?.replaceAll('\\','/').toLowerCase()===target.toLowerCase());
  const sessions=[];
  for(const candidate of candidates){
    const message=await request({type:'thread.open',threadId:candidate.id,historyLimit:30});
    const thread=message.thread?.thread??message.thread;
    const text=(thread.turns??[]).flatMap(t=>(t.items??[]).map(i=>({role:i.type,text:i.text??(i.content??[]).map(c=>c.text??'').join('')})));
    const createdFromPhone=text.some(i=>i.role==='userMessage'&&i.text.includes('CMR_PHONE_NEW_SESSION_OK'));
    const replied=text.some(i=>i.role==='agentMessage'&&i.text.includes('CMR_PHONE_NEW_SESSION_OK'));
    const desktopPhoneReply=text.some(i=>i.role==='agentMessage'&&i.text.includes('CMR_PHONE_SAME_SESSION_OK'));
    sessions.push({id:thread.id,cwd:thread.cwd,createdFromPhone,replied,desktopPhoneReply,turns:thread.turns?.length});
  }
  const report={at:new Date().toISOString(),sessions};
  fs.writeFileSync('evidence/phone-validation.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
  if(!sessions.some(s=>s.createdFromPhone&&s.replied)||!sessions.some(s=>s.desktopPhoneReply))process.exitCode=1;
}finally{clearTimeout(timeout);ws.close();}
