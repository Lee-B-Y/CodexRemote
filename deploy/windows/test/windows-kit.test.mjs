import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectKitFiles } from '../../../scripts/package-windows-host.mjs';
import { KIT_WINDOWS_FILES } from '../shared-host-helpers.mjs';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-kit-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(name,text='fixture')=>{const filename=path.join(root,name);fs.mkdirSync(path.dirname(filename),{recursive:true});fs.writeFileSync(filename,text);return filename;};
  for(const name of KIT_WINDOWS_FILES)put('deploy/windows/'+name);
  put('LICENSE');put('apps/server/dist/index.js');put('apps/server/package.json','{"name":"@codex-mobile/server"}');
  put('docs/shared-domain-windows.md');put('docs/shared-domain-cloud.md');
  put('node_modules/ws/package.json','{"name":"ws"}');put('node_modules/ws/index.js');
  put('packages/protocol/package.json','{"name":"@codex-mobile/protocol"}');put('packages/protocol/dist/index.js');
  fs.mkdirSync(path.join(root,'node_modules/@codex-mobile'),{recursive:true});
  fs.symlinkSync(path.join(root,'packages/protocol'),path.join(root,'node_modules/@codex-mobile/protocol'),'junction');
  const node=put('external/node.exe','MZfixture'),nodeLicense=put('external/LICENSE','Node.js license');
  return {root,put,node,nodeLicense};
}
test('manifest unfolds only the protocol runtime and never traverses Windows private or unrelated files',t=>{
  const f=fixture(t);
  f.put('deploy/windows/private/settings.json','SECRET');f.put('evidence/token.txt','SECRET');f.put('.codex/auth.json','SECRET');f.put('node_modules/other/password.txt','SECRET');f.put('packages/protocol/src/private.ts','SECRET');
  const entries=collectKitFiles(f);
  assert.equal(entries.some(e=>e.destination==='node_modules/@codex-mobile/protocol/dist/index.js'),true);
  assert.equal(entries.some(e=>e.destination==='runtime/node.exe'),true);
  assert.equal(entries.some(e=>e.destination==='runtime/LICENSE'),true);
  for(const entry of entries)assert.equal(fs.readFileSync(entry.source,'utf8').includes('SECRET'),false,entry.destination);
  assert.equal(entries.some(e=>e.destination.includes('private')||e.destination.includes('evidence')||e.destination.includes('/src/')),false);
});
test('manifest rejects unknown generated files and nested links rather than silently publishing them',t=>{
  const f=fixture(t);
  f.put('apps/server/dist/secret.pem','SECRET');
  assert.throws(()=>collectKitFiles(f),/allowlist/i);
  fs.unlinkSync(path.join(f.root,'apps/server/dist/secret.pem'));
  fs.symlinkSync(path.dirname(f.nodeLicense),path.join(f.root,'apps/server/dist/injected'),'junction');
  assert.throws(()=>collectKitFiles(f),/link/i);
});
