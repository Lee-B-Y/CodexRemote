type IdentityStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
/** A durable, profile-scoped identity survives an uncertain creation result. */
export class SideChatCreationIdentity{
 constructor(private readonly storage:IdentityStorage){}
 private key(scope:string,parentId:string):string{return JSON.stringify(['codex-sidechat-pending-v1',scope,parentId]);}
 acquire(scope:string,parentId:string):string{
  const key=this.key(scope,parentId),raw=this.storage.getItem(key);
  if(raw!==null){
   const value=JSON.parse(raw) as {clientRequestId?:unknown};
   if(typeof value.clientRequestId!=='string'||!value.clientRequestId)throw Error('临时聊天创建记录损坏，请先核对主机记录');
   return value.clientRequestId;
  }
  const clientRequestId=crypto.randomUUID();
  this.storage.setItem(key,JSON.stringify({clientRequestId}));
  return clientRequestId;
 }
 complete(scope:string,parentId:string,clientRequestId:string):void{
  const key=this.key(scope,parentId),raw=this.storage.getItem(key);
  if(raw!==null&&(JSON.parse(raw) as {clientRequestId?:unknown}).clientRequestId===clientRequestId)this.storage.removeItem(key);
 }
}
