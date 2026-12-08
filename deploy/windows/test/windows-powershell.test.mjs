import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

test('Windows PowerShell 5.1 exchanges UTF-8 nicknames and paths with the local enrollment process',{skip:process.platform!=='win32'},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmr-主机 test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.copyFileSync(fileURLToPath(new URL('../shared-host-common.ps1',import.meta.url)),path.join(root,'shared-host-common.ps1'));
  fs.writeFileSync(path.join(root,'shared-host.mjs'),`import fs from 'node:fs';const input=JSON.parse(fs.readFileSync(0,'utf8'));process.stdout.write(JSON.stringify({nickname:input.nickname,codexHome:input.local.codexHome,action:process.argv[2]}));`);
  const script=path.join(root,'test.ps1');
  fs.writeFileSync(script,`param([string]$NodePath)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'shared-host-common.ps1')
$nickname=([string][char]0x529e)+[char]0x516c+[char]0x5ba4
$codexHome='C:\\Users\\'+[char]0x6d4b+[char]0x8bd5+'\\.codex'
$result=Invoke-SharedHostEnrollment -Node $NodePath -Action prepare -InputData @{nickname=$nickname;local=@{codexHome=$codexHome}}
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($result | ConvertTo-Json -Compress)))
`);
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result=spawnSync(ps,['-NoProfile','-NonInteractive','-File',script,'-NodePath',process.execPath],{encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(Buffer.from(result.stdout.trim(),'base64').toString('utf8')),{nickname:'办公室',codexHome:'C:\\Users\\测试\\.codex',action:'prepare'});
});
