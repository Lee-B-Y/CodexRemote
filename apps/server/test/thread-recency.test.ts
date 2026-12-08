import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {describe,it,expect} from 'vitest';
import {ThreadRecencyReader,latestPromptAt} from '../src/thread-recency.js';

describe('last user prompt ordering',()=>{
 it('reads prompt recency rather than activity time without changing the Desktop database',async()=>{
  const home=await mkdtemp(join(tmpdir(),'cmr-recency-'));
  try{
   const db=new DatabaseSync(join(home,'state_5.sqlite'));
   db.exec('CREATE TABLE threads (id TEXT, recency_at_ms INTEGER, recency_at INTEGER, updated_at_ms INTEGER)');
   db.prepare('INSERT INTO threads VALUES (?,?,?,?)').run('a',10001,10,99999);
   db.prepare('INSERT INTO threads VALUES (?,?,?,?)').run('b',20002,20,30000);
   const reader=new ThreadRecencyReader(home);
   expect(reader.get('a')).toBe(10001);expect(reader.get('b')).toBe(20002);
   expect(db.prepare('SELECT updated_at_ms FROM threads WHERE id=?').get('a')).toEqual({updated_at_ms:99999});
   db.close();
  }finally{await rm(home,{recursive:true,force:true});}
 });
 it('uses accepted user items and ignores assistant, tools and pending steering messages',()=>{
  expect(latestPromptAt({turns:[{startedAt:100,items:[{type:'userMessage'}]},{startedAt:300,items:[{type:'agentMessage',createdAt:900},{type:'steeringUserMessage',status:'pending',createdAt:800}]}]})).toBe(100000);
  expect(latestPromptAt({turns:[{startedAt:100,items:[{type:'steeringUserMessage',status:'accepted',createdAt:400}]}]})).toBe(400000);
 });
 it('does not substitute arbitrary activity when prompt information is unavailable',()=>{
  const reader=new ThreadRecencyReader(join(tmpdir(),'missing-cmr-recency'));
  expect(reader.get('absent')).toBe(0);
  expect(latestPromptAt({updatedAt:999,turns:[{startedAt:888,items:[{type:'agentMessage'}]}]})).toBe(0);
 });
});
