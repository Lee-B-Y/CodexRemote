import {afterEach,describe,expect,it,vi} from 'vitest';
import {PromptDeliveryTracker,dispatchAcknowledgedPrompt,draftSendTarget} from '../src/lib/promptDelivery';

afterEach(()=>vi.useRealTimers());
describe('host-acknowledged prompt delivery',()=>{
 it('binds a prepared draft to its original thread and credential scope across UI navigation',()=>{
  expect(draftSendTarget('new-selected','host-a',{scope:'host-a',threadId:'original'})).toBe('original');
  expect(draftSendTarget('new-selected','host-b',{scope:'host-a',threadId:'original'})).toBeNull();
  expect(draftSendTarget('selected','host-a')).toBe('selected');
 });
 it('does not treat successful socket write as host acceptance',async()=>{
  const tracker=new PromptDeliveryTracker();let settled=false;
  const result=dispatchAcknowledgedPrompt({tracker,requestId:'r',threadId:'t',send:()=>true,isCurrent:()=>true}).then(outcome=>{settled=true;return outcome;});
  await Promise.resolve();await Promise.resolve();expect(settled).toBe(false);
  tracker.handle({type:'turn.started',requestId:'r',threadId:'t'});
  expect(await result).toBe('accepted');
 });
 it('accepts a durable queue receipt and rejects receipts for another thread',async()=>{
  const tracker=new PromptDeliveryTracker();
  const result=dispatchAcknowledgedPrompt({tracker,requestId:'queue',threadId:'a',send:()=>true,isCurrent:()=>true});
  await Promise.resolve();await Promise.resolve();
  expect(tracker.handle({type:'prompt.queued',requestId:'queue',threadId:'b'})).toBe(false);
  expect(tracker.handle({type:'prompt.queued',requestId:'queue',threadId:'a'})).toBe(true);
  expect(await result).toBe('accepted');
 });
 it('persists dispatch intent first and never sends after the selected target changes',async()=>{
  const tracker=new PromptDeliveryTracker();let current=true;const calls:string[]=[];
  const result=await dispatchAcknowledgedPrompt({tracker,requestId:'r',threadId:'t',isCurrent:()=>current,
   beforeDispatch:async()=>{calls.push('persist');current=false;},send:()=>{calls.push('send');return true;}});
  expect(result).toBe('not-sent');expect(calls).toEqual(['persist']);
 });
 it('keeps delivery unknown on write exceptions, server errors and loss of connection',async()=>{
  for(const kind of ['exception','error','disconnect']){
   const tracker=new PromptDeliveryTracker();
   const result=dispatchAcknowledgedPrompt({tracker,requestId:kind,threadId:'t',isCurrent:()=>true,
    send:()=>{if(kind==='exception')throw Error('socket');return true;}});
   await Promise.resolve();await Promise.resolve();
   if(kind==='error')tracker.handle({type:'error',requestId:kind,code:'request_failed'});
   if(kind==='disconnect')tracker.close();
   expect(await result).toBe('unknown');
  }
 });
 it('keeps a draft editable when the shared Bridge definitively rejected the send',async()=>{
  for(const code of ['shared_thread_resume_failed','shared_thread_busy_before_send']){
   const tracker=new PromptDeliveryTracker();
   const result=dispatchAcknowledgedPrompt({tracker,requestId:code,threadId:'t',isCurrent:()=>true,
    send:()=>{tracker.handle({type:'error',requestId:code,code});return true;}});
   expect(await result).toBe('not-sent');
  }
 });
 it('returns not-sent if no transport write occurred and unknown after an acknowledgment timeout',async()=>{
  const tracker=new PromptDeliveryTracker(50);
  expect(await dispatchAcknowledgedPrompt({tracker,requestId:'no',threadId:'t',isCurrent:()=>true,send:()=>false})).toBe('not-sent');
  vi.useFakeTimers();
  const result=dispatchAcknowledgedPrompt({tracker,requestId:'late',threadId:'t',isCurrent:()=>true,send:()=>true});
  await vi.advanceTimersByTimeAsync(51);expect(await result).toBe('unknown');
 });
 it('registers before writing so an immediate host acknowledgment cannot be lost',async()=>{
  const tracker=new PromptDeliveryTracker();
  const result=dispatchAcknowledgedPrompt({tracker,requestId:'r',threadId:'t',isCurrent:()=>true,
   send:()=>{tracker.handle({type:'turn.started',requestId:'r',threadId:'t'});return true;}});
  expect(await result).toBe('accepted');
 });
});
