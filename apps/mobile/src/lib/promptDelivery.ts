export type DeliveryOutcome='accepted'|'not-sent'|'unknown';
export function draftSendTarget(selectedThreadId:string|null,currentScope:string|undefined,attempt?:{scope:string;threadId:string}):string|null{
 if(attempt)return currentScope===attempt.scope&&attempt.threadId?attempt.threadId:null;
 return selectedThreadId;
}
interface PendingDelivery {
 threadId:string;
 acceptedTypes:Set<string>;
 requireThreadId:boolean;
 finish:(outcome:DeliveryOutcome)=>void;
}

/** A socket write is provisional; only the matching host receipt accepts it. */
export class PromptDeliveryTracker {
 private readonly pending=new Map<string,PendingDelivery>();
 constructor(private readonly timeoutMs=30_000){}
 register(requestId:string,threadId:string,acceptedTypes=['turn.started','prompt.queued'],requireThreadId=true){
  if(this.pending.has(requestId))throw Error('Delivery request is already pending.');
  let finish!:(outcome:DeliveryOutcome)=>void;
  const completion=new Promise<DeliveryOutcome>(resolve=>{
   const timer=globalThis.setTimeout(()=>finish('unknown'),this.timeoutMs);
   finish=outcome=>{
    if(this.pending.get(requestId)?.finish!==finish)return;
    globalThis.clearTimeout(timer);this.pending.delete(requestId);resolve(outcome);
   };
   this.pending.set(requestId,{threadId,acceptedTypes:new Set(acceptedTypes),requireThreadId,finish});
  });
  return {completion,finish};
 }
 handle(value:unknown):boolean{
  if(!value||typeof value!=='object')return false;
  const message=value as {type?:unknown;requestId?:unknown;threadId?:unknown;code?:unknown};
  if(typeof message.requestId!=='string')return false;
  const pending=this.pending.get(message.requestId);
  if(!pending)return false;
  if(message.type==='error'){
   const definitelyNotSent = message.code === 'shared_thread_resume_failed' || message.code === 'shared_thread_busy_before_send';
   pending.finish(definitelyNotSent ? 'not-sent' : 'unknown');
   return true;
  }
  if(typeof message.type!=='string'||!pending.acceptedTypes.has(message.type))return false;
  if((pending.requireThreadId||message.threadId!==undefined)&&message.threadId!==pending.threadId)return false;
  pending.finish('accepted');return true;
 }
 close():void{for(const pending of [...this.pending.values()])pending.finish('unknown');}
}

export async function dispatchAcknowledgedPrompt(options:{
 tracker:PromptDeliveryTracker;requestId:string;threadId:string;
 isCurrent:()=>boolean;send:()=>boolean;beforeDispatch?:()=>Promise<void>;
 onSent?:()=>void;acceptedTypes?:string[];requireThreadId?:boolean;
}):Promise<DeliveryOutcome>{
 if(!options.isCurrent())return 'not-sent';
 try{await options.beforeDispatch?.();}catch{return 'not-sent';}
 if(!options.isCurrent())return 'not-sent';
 let pending:ReturnType<PromptDeliveryTracker['register']>;
 try{pending=options.tracker.register(options.requestId,options.threadId,options.acceptedTypes,options.requireThreadId);}
 catch{return 'unknown';}
 try{
  if(options.send())options.onSent?.();
  else pending.finish('not-sent');
 }catch{pending.finish('unknown');}
 return pending.completion;
}
