import fs from 'node:fs';
import WebSocket from 'ws';
const settings=JSON.parse(fs.readFileSync('deploy/windows/private/settings.json','utf8'));
const parent='01a1f810-35c2-7f52-a25c-2185875bec4b';
const expected=['01a1f810-399b-7641-a0f3-faf8f80330d7','01a1f830-eec4-7ae3-88df-4d782277f692'];
const messages=[],threads=new Map(),report={at:new Date().toISOString(),parent,controlRequestsSent:0};
const socket=new WebSocket('wss://codex.hitlee.de5.net/ws',['codex-mobile-v1',`token.${Buffer.from(settings.token).toString('base64url')}`],{origin:'https://localhost',handshakeTimeout:10000});
const wait=async(fn,ms=20000)=>{const until=Date.now()+ms;while(Date.now()<until){const result=fn();if(result)return result;await new Promise(r=>setTimeout(r,100));}throw Error('Read-only discovery timeout');};
socket.on('message',raw=>{const value=JSON.parse(raw.toString());messages.push(value);for(const thread of value.threads??value.upserted??[])threads.set(thread.id,thread);});
try{
 await new Promise((r,reject)=>{socket.once('open',r);socket.once('error',reject);});
 await wait(()=>messages.some(m=>m.type==='welcome'));
 socket.send(JSON.stringify({type:'thread.open',requestId:'discover-isolated-parent',threadId:parent,historyLimit:20}));
 const opened=await wait(()=>messages.find(m=>m.requestId==='discover-isolated-parent'));
 if(opened.type==='error')throw Error(opened.code+': '+opened.message);
 socket.send(JSON.stringify({type:'threads.list',requestId:'list-after-isolated-open'}));
 await wait(()=>messages.find(m=>m.requestId==='list-after-isolated-open'));
 await wait(()=>expected.every(id=>threads.get(id)?.sideChat?.parentThreadId===parent));
 report.children=expected.map(id=>{const child=threads.get(id);return {id,parentThreadId:child.sideChat.parentThreadId,persistent:child.sideChat.persistent,canCreateSideChat:child.canCreateSideChat};});
 report.ok=report.children.every(child=>child.persistent&&child.canCreateSideChat===false);
 if(!report.ok)throw Error('Unexpected side-chat capability or relation');
}catch(error){report.error=String(error);process.exitCode=1;}
finally{socket.terminate();fs.writeFileSync('evidence/public-sidechat-discovery.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
