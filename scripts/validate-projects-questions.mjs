import fs from 'node:fs';
import WebSocket from 'ws';
import {readDesktopProjects} from '../apps/server/dist/desktop-projects.js';

const settings=JSON.parse(fs.readFileSync('deploy/windows/private/settings.json','utf8'));
const threadId='01a1ede6-6536-7103-a66e-749158d43081';
const ws=new WebSocket('wss://codex.hitlee.de5.net/ws',['codex-mobile-v1','token.'+Buffer.from(settings.token).toString('base64url')],{origin:'https://localhost',handshakeTimeout:10000});
const messages=new Map();
try{
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{ws.terminate();reject(Error('Projects/questions verification timed out'));},30000);
    ws.on('error',reject);
    ws.on('message',raw=>{
      const value=JSON.parse(raw);
      if(value.type==='welcome'){
        ws.send(JSON.stringify({type:'projects.list',requestId:'verify-projects'}));
        ws.send(JSON.stringify({type:'user-input.list',requestId:'verify-questions',threadId}));
      }
      if(!['verify-projects','verify-questions'].includes(value.requestId))return;
      if(value.type==='error'){clearTimeout(timer);reject(Error(value.code+': '+value.message));return;}
      messages.set(value.requestId,value);
      if(messages.size===2){clearTimeout(timer);resolve();}
    });
  });
  const projects=messages.get('verify-projects'),questions=messages.get('verify-questions');
  const expected=await readDesktopProjects('C:\\Users\\Lee\\.codex');
  if(projects.type!=='projects.snapshot'||!projects.available||JSON.stringify(projects.projects)!==JSON.stringify(expected.projects))throw Error('Project snapshot differs from Desktop metadata');
  if(questions.type!=='user-input.snapshot')throw Error('Question snapshot missing');
  const report={at:new Date().toISOString(),ok:true,projects:projects.projects.map(p=>({name:p.name,assigned:p.threadIds.length})),pendingQuestions:questions.requests.flatMap(r=>r.questions).map(q=>({title:q.title,options:q.options.map(o=>o.label)}))};
  fs.writeFileSync('evidence/projects-questions-public-validation.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}finally{ws.close();}
