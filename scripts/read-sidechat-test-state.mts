import {DesktopIpcBridge} from '../apps/server/src/desktop-ipc-bridge.ts';
const ipc=new DesktopIpcBridge(true);
try{
 await ipc.start();for(let i=0;i<100&&!ipc.ready;i++)await new Promise(r=>setTimeout(r,100));
 const thread=await ipc.openConversation('01a1f810-35c2-7f52-a25c-2185875bec4b','local',10000,false);
 console.log(JSON.stringify(thread?Object.fromEntries(['id','currentPermissions','latestThreadSettings','latestReasoningEffort','latestModel','latestCollaborationMode'].map(key=>[key,thread[key]])):null,null,2));
}finally{await ipc.stop();}
