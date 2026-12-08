import {describe,it,expect} from 'vitest';
import {SideChatCreationIdentity} from '../src/lib/sideChatCreationIdentity';
describe('side chat creation retry identity',()=>{
 it('keeps the same identity across app restart until a matching result is confirmed',()=>{
  const values=new Map<string,string>();const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
  const first=new SideChatCreationIdentity(storage);const id=first.acquire('hostA','parent');
  const reopened=new SideChatCreationIdentity(storage);
  expect(reopened.acquire('hostA','parent')).toBe(id);
  expect(reopened.acquire('hostB','parent')).not.toBe(id);
  reopened.complete('hostA','parent','stale-id');expect(reopened.acquire('hostA','parent')).toBe(id);
  reopened.complete('hostA','parent',id);expect(reopened.acquire('hostA','parent')).not.toBe(id);
 });
 it('refuses unavailable/corrupt storage before a new creation can be dispatched',()=>{
  expect(()=>new SideChatCreationIdentity({getItem:()=>'{bad',setItem:()=>{},removeItem:()=>{}}).acquire('s','p')).toThrow();
  expect(()=>new SideChatCreationIdentity({getItem:()=>null,setItem:()=>{throw Error('full');},removeItem:()=>{}}).acquire('s','p')).toThrow('full');
 });
});
