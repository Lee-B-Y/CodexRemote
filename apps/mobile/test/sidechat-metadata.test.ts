import {describe,it,expect} from 'vitest';
import {normalizeThreadPayload,mergeThreadSummaries} from '../src/hooks/useRemote';

describe('side chat metadata across snapshots',()=>{
 it('uses persistent attachment without treating an ordinary fork as a side chat',()=>{
  expect(normalizeThreadPayload({id:'child',attachedToThreadId:'parent',historyMode:'paginated'}).thread)
   .toMatchObject({sideChat:{parentThreadId:'parent',persistent:true},historyMode:'paginated'});
  expect(normalizeThreadPayload({id:'fork',forkedFromId:'parent',parentThreadId:'parent'}).thread?.sideChat).toBeUndefined();
 });
 it('keeps orphaned native side chats and resolves only verified local parent routes',()=>{
  expect(normalizeThreadPayload({id:'orphan',sideConversation:true}).thread?.sideChat)
   .toEqual({parentThreadId:null,persistent:false});
  expect(normalizeThreadPayload({id:'side',sideConversation:true,sideConversationParentNavigationPath:'/local/parent?foo=1'}).thread?.sideChat)
   .toEqual({parentThreadId:'parent',persistent:false});
  expect(normalizeThreadPayload({id:'side',sideConversation:true,sideConversationParentNavigationPath:'https://evil/local/parent'}).thread?.sideChat?.parentThreadId).toBeNull();
 });
 it('retains authoritative metadata through partial list updates',()=>{
  const previous=normalizeThreadPayload({id:'s',sideChat:{parentThreadId:'p',persistent:true},canCreateSideChat:false}).thread!;
  const merged=mergeThreadSummaries([previous],[{id:'s',preview:'x',cwd:'',modelProvider:'',updatedAt:1,status:'idle'}],false);
  expect(merged[0]?.sideChat).toEqual({parentThreadId:'p',persistent:true});
  expect(merged[0]?.canCreateSideChat).toBe(false);
 });
});
