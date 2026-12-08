import fs from 'node:fs/promises';
import { AppServerBridge } from '../apps/server/src/app-server-bridge.ts';
const bridge=new AppServerBridge({codexBin:process.env.CODEX_BIN!,env:{...process.env,CODEX_HOME:'C:\\Users\\Lee\\.codex'},expectedCodexHome:'C:\\Users\\Lee\\.codex'});
try{
 await bridge.start();let cursor:string|null=null;const counts:Record<string,number>={};let total=0;
 const seen=new Set<string>();
 do{const page:any=await bridge.request('thread/list',{limit:100,cursor,useStateDbOnly:true,sourceKinds:[]});for(const t of page.data){counts[t.historyMode??'missing']=(counts[t.historyMode??'missing']??0)+1;total++;}cursor=page.nextCursor??null;if(cursor&&seen.has(cursor))throw Error('Repeated cursor');if(cursor)seen.add(cursor);}while(cursor&&total<5000);
 const dedicated:any=await bridge.request('thread/read',{threadId:'01a1ede6-6536-7103-a66e-749158d43081',includeTurns:false});
 const report={at:new Date().toISOString(),total,historyModes:counts,dedicatedTestHistoryMode:dedicated.thread?.historyMode};
 await fs.writeFile('evidence/sidechat-history-modes.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await bridge.stopAndWait();}
