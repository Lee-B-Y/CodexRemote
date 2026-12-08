import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const field=bytes=>{const length=Buffer.alloc(4);length.writeUInt32BE(bytes.length);return Buffer.concat([length,bytes]);};
const publicKey='ssh-ed25519 '+Buffer.concat([field(Buffer.from('ssh-ed25519')),field(Buffer.alloc(32,1))]).toString('base64');
const request={schemaVersion:1,id:'test-pc',nickname:'Test',token:'c'.repeat(64),publicKey};
const local={account:'PC\\Alice',accountSid:'S-1-5-21-1-2-3-1001',desktopVersion:'26.1111.2228.0'};
const validResponse={schemaVersion:1,id:'test-pc',nickname:'Test',publicUrl:'https://codex.hitlee.de5.net',sshHost:'hitlee.de5.net',sshUser:'cmr-test-pc',remotePort:18788,localPort:8787,sshHostKey:publicKey};

test('rejected cloud response or malformed Desktop version leaves pending enrollment intact and emits no credentials',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-import-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const filename of ['shared-host.mjs','shared-host-helpers.mjs'])fs.copyFileSync(fileURLToPath(new URL('../'+filename,import.meta.url)),path.join(root,filename));
  const privateDir=path.join(root,'private');fs.mkdirSync(privateDir);
  const initial={'registration-request.json':JSON.stringify(request),'enrollment.json':JSON.stringify({schemaVersion:1,account:local.account,accountSid:local.accountSid}),'id_ed25519':'test sentinel: never executed'};
  for(const [filename,value] of Object.entries(initial))fs.writeFileSync(path.join(privateDir,filename),value);
  const responsePath=path.join(root,'response.json');
  for(const [response,environment] of [[{...validResponse,id:'other-pc'},local],[validResponse,{...local,desktopVersion:'invalid'}]]){
    fs.writeFileSync(responsePath,JSON.stringify(response));
    const result=spawnSync(process.execPath,[path.join(root,'shared-host.mjs'),'import'],{input:JSON.stringify({responsePath,local:environment}),encoding:'utf8',windowsHide:true,timeout:5000});
    assert.equal(result.status,1,result.stdout);
    assert.equal((result.stdout+result.stderr).includes(request.token),false);
    assert.deepEqual(fs.readdirSync(privateDir).sort(),Object.keys(initial).sort());
    for(const [filename,value] of Object.entries(initial))assert.equal(fs.readFileSync(path.join(privateDir,filename),'utf8'),value);
  }
});
