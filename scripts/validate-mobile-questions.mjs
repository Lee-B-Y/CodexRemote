import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {DesktopIpcBridge,conversationIsActive} from '../apps/server/dist/desktop-ipc-bridge.js';
import {asyncUserInputs} from '../apps/server/dist/user-input.js';

// Confined to the pre-existing isolated acceptance conversation. Never targets the working chat.
const threadId='01a1ede6-6536-7103-a66e-749158d43081';
const file='evidence/mobile-questions-validation.json';
const report=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{threadId};
if(report.threadId!==threadId)throw Error('Unexpected acceptance conversation');
const stage=process.argv[2]??'inspect';
const ipc=new DesktopIpcBridge(true);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wait=async(fn,limit=60000)=>{const end=Date.now()+limit;while(Date.now()<end){const value=fn();if(value)return value;await sleep(300);}throw Error('Acceptance condition timed out');};
try{
  await ipc.start();await wait(()=>ipc.ready,10000);
  const thread=await ipc.openConversation(threadId,'local',15000,true);
  if(!thread||!ipc.hasOwner(threadId)||ipc.isControlStateUncertain(threadId))throw Error('Dedicated Desktop owner is unavailable');
  if(stage==='prepare'){
    if(report.startedAt)throw Error('Question test already started; inspect or verify existing test');
    if(conversationIsActive(thread))throw Error('Dedicated conversation is busy');
    report.startedAt=new Date().toISOString();report.messageId=randomUUID();
    fs.writeFileSync(file,JSON.stringify(report,null,2));
    await ipc.startTurn(threadId,{threadId,clientUserMessageId:report.messageId,input:[{type:'text',text:
      'This is an isolated CodexRemote mobile question acceptance test. Do not inspect files, run shell commands, access the network, or edit anything. Use functions.request_user_input_async to ask exactly one question: "CodexRemote 手机问答验收：请选择回复标记". Offer options "CMR_MOBILE_ANSWER_OK" (description "验证手机回答后桌面会话继续") and "CMR_OTHER" (description "备用测试选项"). Allow a free-text answer as usual. After asking, wait for the user answer; do not answer for the user. Once the answer arrives, reply exactly with the selected answer, with no tools or extra text.'}]});
    const inputs=await wait(()=>{const pending=asyncUserInputs(threadId,ipc.getConversation(threadId)??{});return pending.length?pending:null;});
    report.pending={at:new Date().toISOString(),requests:inputs};
    console.log(JSON.stringify({stage,pending:inputs},null,2));
  }else if(stage==='inspect'){
    console.log(JSON.stringify({active:conversationIsActive(thread),pending:asyncUserInputs(threadId,thread),native:thread.requests??[],latestSettings:thread.latestThreadSettings},null,2));
  }else if(stage==='verify'){
    const settings=JSON.parse(fs.readFileSync('deploy/windows/private/settings.json','utf8'));
    const ws=new WebSocket('wss://codex.hitlee.de5.net/ws',['codex-mobile-v1','token.'+Buffer.from(settings.token).toString('base64url')],{origin:'https://localhost',handshakeTimeout:10000});
    const response=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ws.terminate();reject(Error('Public question verification timed out'));},30000);
      ws.on('error',reject);ws.on('message',raw=>{const m=JSON.parse(raw);if(m.type==='welcome')ws.send(JSON.stringify({type:'user-input.list',threadId,requestId:'verify-mobile-question'}));
        if(m.requestId==='verify-mobile-question'){clearTimeout(timer);ws.close();m.type==='error'?reject(Error(m.message)):resolve(m);}});
    });
    const current=await wait(()=>{const c=ipc.getConversation(threadId);return c&&!conversationIsActive(c)?c:null;},45000);
    const turns=current.turns??[];
    const replyItems=turns.flatMap(turn=>turn.items??[]).filter(item=>item.type==='userMessage'&&(item.content??[]).some(part=>part.type==='text'&&part.text?.includes('send_user_message_question_reply')&&part.text?.includes('CMR_MOBILE_ANSWER_OK')));
    const answers=turns.flatMap(turn=>turn.items??[]).filter(item=>item.type==='agentMessage'&&item.text?.trim()==='CMR_MOBILE_ANSWER_OK');
    const ok=response.type==='user-input.snapshot'&&response.requests.length===0&&replyItems.length===1&&answers.length>=1;
    report.result={at:new Date().toISOString(),ok,pending:response.requests?.length,structuredReplies:replyItems.length,exactAgentAnswers:answers.length};
    console.log(JSON.stringify(report.result,null,2));
    if(!ok)process.exitCode=1;
  }else throw Error('Unknown acceptance stage');
}catch(error){report.lastError={at:new Date().toISOString(),stage,message:String(error)};console.error(error);process.exitCode=1;}
finally{fs.writeFileSync(file,JSON.stringify(report,null,2));await ipc.stop();}
process.exit(process.exitCode??0);
