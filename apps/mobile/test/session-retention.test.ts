import {describe,it,expect,vi} from 'vitest';
import {compactCache,expireRemoteCache,pruneStoredRemoteCaches,SESSION_RETENTION_MS,type RemoteCacheSnapshot} from '../src/lib/remoteCache';
import {normalizeThreadPayload} from '../src/hooks/useRemote';
import {buildThreadNavigation} from '../src/components/ThreadList';
import type {RemoteThread} from '../src/types/protocol';

const now=1800000000000;
const thread=(id:string,lastPromptAt:number,updatedAt:number)=>({id,title:id,preview:'',cwd:'D:/project',modelProvider:'',state:'idle',unread:0,parentThreadId:null,agentNickname:null,agentRole:null,source:null,lastPromptAt,updatedAt} as RemoteThread);
function snapshot():RemoteCacheSnapshot{
 return {schema:4,savedAt:now,threads:[thread('old',10,999),thread('recent',20,30)],syncCursor:8,threadIndexVersion:3,selectedThreadId:'old',
  messagesByThread:{old:[{id:'o',threadId:'old',turnId:'old-turn',role:'user',content:'old',createdAt:1,status:'complete'}],recent:[]},
  historyByThread:{old:{nextCursor:'older',backwardsCursor:null,hasMore:true,loaded:true}},
  lastViewedAtByThread:{old:now-SESSION_RETENTION_MS-1,recent:now-SESSION_RETENTION_MS}};
}
describe('prompt ordering and local retention',()=>{
 it('does not rank a pending or rejected steering message as a new prompt',()=>{
  const normalized=normalizeThreadPayload({id:'t',turns:[{id:'turn',startedAt:100,items:[
   {id:'u',type:'userMessage',content:[{type:'text',text:'real'}],createdAt:110},
   {id:'pending',type:'steeringUserMessage',status:'pending',restoreMessage:{text:'not sent',createdAt:900}},
  ]}]});
  expect(normalized.thread?.lastPromptAt).toBe(110000);
 });
 it('cleans expired histories in previous connection scopes without touching unrelated settings',async()=>{
  const value=snapshot();value.lastViewedAtByThread={old:now-SESSION_RETENTION_MS-1};
  const values=new Map([['codex-mobile.remote-cache.v4.old-profile',JSON.stringify(value)],['pairing-setting','keep']]);
  vi.stubGlobal('indexedDB',undefined);
  vi.stubGlobal('localStorage',{get length(){return values.size;},key:(i:number)=>[...values.keys()][i]??null,
    getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value),removeItem:(key:string)=>values.delete(key)});
  try{
   await pruneStoredRemoteCaches(undefined,now);
   expect(JSON.parse(values.get('codex-mobile.remote-cache.v4.old-profile')!).messagesByThread).toEqual({});
   expect(values.get('pairing-setting')).toBe('keep');
  }finally{vi.unstubAllGlobals();}
 });
 it('sorts Recent and project sessions by user prompt even while an older session emits fresh activity',()=>{
  const nav=buildThreadNavigation([thread('old',10,999),thread('recent',20,30)],[{id:'p',name:'Project',rootPaths:[],threadIds:['old','recent']}]);
  expect(nav.recent.map(t=>t.id)).toEqual(['recent','old']);
  expect(nav.projects[0]?.items.map(t=>t.id)).toEqual(['recent','old']);
 });
 it('expires only sessions not viewed for MORE than seven days; clears history cursors and stale selection',()=>{
  const original=snapshot(),cleaned=expireRemoteCache(original,now);
  expect(cleaned.messagesByThread).toEqual({recent:[]});
  expect(cleaned.historyByThread).toEqual({});
  expect(cleaned.lastViewedAtByThread).toEqual({recent:now-SESSION_RETENTION_MS});
  expect(cleaned.selectedThreadId).toBeNull();
  expect(cleaned.threads).toEqual(original.threads); // Small remote list remains available to reopen a purged history.
  expect(original.messagesByThread.old).toHaveLength(1);
 });
 it('migrates old caches once using their saved time, never the new sync/save time',()=>{
  const legacy=snapshot();delete legacy.lastViewedAtByThread;legacy.selectedThreadId=null;
  const migrated=expireRemoteCache(legacy,now);
  expect(migrated.lastViewedAtByThread?.old).toBe(now);
  expect(expireRemoteCache({...migrated,savedAt:now+SESSION_RETENTION_MS+1},now+SESSION_RETENTION_MS+1).messagesByThread).toEqual({});
 });
 it('does not grant unseen background messages a new viewing time',()=>{
  const value=snapshot();value.lastViewedAtByThread={};value.selectedThreadId=null;
  expect(compactCache(value,now).messagesByThread).toEqual({});
 });
 it('retains more than 24 recently viewed sessions, still bounding each conversation history',()=>{
  const value=snapshot();value.lastViewedAtByThread={};value.messagesByThread={};
  for(let i=0;i<30;i++){const id=`t${i}`;value.lastViewedAtByThread[id]=now;value.messagesByThread[id]=Array.from({length:510},(_,n)=>({id:`m${n}`,threadId:id,role:'assistant',content:'text',createdAt:now,status:'complete'}));}
  const compacted=compactCache(value,now);
  expect(Object.keys(compacted.messagesByThread)).toHaveLength(30);
  expect(compacted.messagesByThread.t0).toHaveLength(500);
 });
});
