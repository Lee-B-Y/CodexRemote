import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  validateRequest, validateResponse, validateDesktop, buildHostSettings,
  supervisorParameters, validateEd25519Key, isAllowedKitPath,
} from '../shared-host-helpers.mjs';

const jwk = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' });
const field = bytes => { const n=Buffer.alloc(4);n.writeUInt32BE(bytes.length);return Buffer.concat([n,bytes]); };
const publicKey='ssh-ed25519 '+Buffer.concat([field(Buffer.from('ssh-ed25519')),field(Buffer.from(jwk.x,'base64url'))]).toString('base64');
const request={schemaVersion:1,id:'work-pc',nickname:'Work Windows',token:'a'.repeat(64),publicKey};
const response={schemaVersion:1,id:'work-pc',nickname:'Work Windows',publicUrl:'https://codex.hitlee.de5.net',sshHost:'hitlee.de5.net',sshUser:'cmr-work-pc',remotePort:18788,localPort:8787,sshHostKey:publicKey};
const local={account:'PC\\Alice',accountSid:'S-1-5-21-1-2-3-1001',node:'C:\\kit\\runtime\\node.exe',powershell:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',ssh:'C:\\Windows\\System32\\OpenSSH\\ssh.exe',codexHome:'C:\\Users\\Alice\\.codex',desktopInstallDirectory:'C:\\Program Files\\WindowsApps\\OpenAI.Codex',desktopVersion:'26.1111.2228.0',fileRoots:['C:\\Users\\Alice']};

test('request accepts dedicated hex64 credentials and rejects identity or key injection',()=>{
  assert.deepEqual(validateRequest(request),request);
  for(const invalid of [{id:'../lee'},{id:'a'.repeat(25)},{id:'Work-PC'},{token:'x'.repeat(64)},{token:'a'.repeat(63)},{publicKey:publicKey+'\ncommand=bad'},{nickname:'bad\nname'},{schemaVersion:2},{extra:'token'}]){
    assert.throws(()=>validateRequest({...request,...invalid}));
  }
});
test('cloud response stays bound to the local request, fixed domain and dedicated listener',()=>{
  assert.deepEqual(validateResponse(response,request),response);
  for(const invalid of [{id:'other'},{nickname:'Other'},{publicUrl:'https://evil.example'},{publicUrl:response.publicUrl+'/'},{sshHost:'-oProxyCommand=bad'},{sshUser:'root'},{remotePort:18787},{remotePort:19000},{remotePort:'18788'},{localPort:8788},{sshHostKey:'ssh-ed25519 YWJj'},{sshHostKey:publicKey+' comment'},{schemaVersion:0},{token:request.token}]){
    assert.throws(()=>validateResponse({...response,...invalid},request));
  }
});
test('Ed25519 parsing verifies SSH field lengths and algorithm',()=>{
  assert.equal(validateEd25519Key(publicKey),publicKey);
  for(const key of ['ssh-rsa '+publicKey.split(' ')[1],publicKey+'\r',publicKey.replace(/.$/,'!'),'ssh-ed25519 '+Buffer.alloc(51).toString('base64')])assert.throws(()=>validateEd25519Key(key));
});
test('new hosts accept Desktop upgrades while retaining the verification baseline and current account',()=>{
  const settings=buildHostSettings(request,response,local);
  assert.equal(settings.serverId,'work-pc');
  assert.equal(settings.taskPrefix,'CodexRemote-work-pc');
  assert.equal(settings.account,'PC\\Alice');
  assert.equal(settings.codexHome,'C:\\Users\\Alice\\.codex');
  assert.equal(settings.testedDesktopVersion,'26.1111.2228.0');
  assert.equal(settings.localPort,8787);
  assert.equal(settings.remotePort,18788);
  assert.equal(settings.tunnelUser,'cmr-work-pc');
  for(const version of ['26.1111.9664.0','26.1120.1.0']){
    const upgraded=buildHostSettings(request,response,{...local,desktopVersion:version});
    assert.equal(upgraded.testedDesktopVersion,'26.1111.2228.0');
    assert.equal(upgraded.codexHome,'C:\\Users\\Alice\\.codex');
    assert.equal(validateDesktop({...local,desktopVersion:version}).desktopVersion,version);
  }
  for(const version of [undefined,'','unknown','26.1111.9664.0\n','26.1111;bad']){
    assert.throws(()=>validateDesktop({...local,desktopVersion:version}),/version/i);
  }
  assert.throws(()=>buildHostSettings(request,response,{...local,fileRoots:['relative']}));
});
test('supervisor defaults preserve Lee and explicit unsafe settings fail before spawning',()=>{
  assert.deepEqual(supervisorParameters({}),{localPort:8787,remotePort:18787,serverId:'lee-windows-codex'});
  assert.deepEqual(supervisorParameters({localPort:8787,remotePort:18800,serverId:'work-pc'}),{localPort:8787,remotePort:18800,serverId:'work-pc'});
  for(const settings of [{localPort:0},{localPort:'8787'},{remotePort:65536},{serverId:'../pc'},{serverId:''}])assert.throws(()=>supervisorParameters(settings));
});
test('kit allowlist rejects credentials, evidence, unknown dependencies and nested symlink payloads',()=>{
  for(const filename of ['deploy/windows/supervisor.mjs','deploy/windows/prepare-shared-host.ps1','apps/server/dist/index.js','apps/server/package.json','node_modules/ws/lib/websocket.js','node_modules/@codex-mobile/protocol/dist/index.js','node_modules/@codex-mobile/protocol/package.json','runtime/node.exe','runtime/LICENSE','LICENSE'])assert.equal(isAllowedKitPath(filename),true,filename);
  for(const filename of ['deploy/windows/private/settings.json','deploy/windows/test/secret.json','deploy/windows/.codex/x','apps/server/dist/private/token.json','apps/server/dist/evidence/x','node_modules/@codex-mobile/protocol/src/index.ts','node_modules/unknown/index.js','runtime/secret.txt','evidence/test.json','.env','../LICENSE','deploy/windows/../private/id_ed25519'])assert.equal(isAllowedKitPath(filename),false,filename);
});
