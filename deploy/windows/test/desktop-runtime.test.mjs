import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareDesktopRuntime, pruneDesktopRuntimes } from '../desktop-runtime.mjs';
import { sharedAppServerCommand } from '../shared-app-server-helpers.mjs';
import { isAllowedKitPath } from '../shared-host-helpers.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cmr-runtime-'));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const privateDir = path.join(base, 'private');
  const cache = path.join(privateDir, 'desktop-runtime');
  function install(version) {
    const InstallLocation = path.join(base, 'Store-' + version);
    const source = path.join(InstallLocation, 'app', 'resources');
    fs.mkdirSync(source, {recursive:true});
    for (const file of ['codex.exe','codex-code-mode-host.exe','codex-command-runner.exe','app.asar'])
      fs.writeFileSync(path.join(source,file), file + version);
    return {InstallLocation, Version:version, source};
  }
  return {privateDir, cache, install};
}

test('removing the old Store package and staging its successor preserves matched executables', t => {
  const {privateDir, install} = fixture(t);
  const previous = install('26.1209.5187.0');
  const pinned = prepareDesktopRuntime(privateDir, previous);
  const settings = {codexHome:'C:\\Users\\Alice\\.codex',sharedAppServerOwner:'scheduled-task',
    sharedAppServerUrl:'ws://127.0.0.1:8788'};
  const command = sharedAppServerCommand(settings, pinned, {CodeX_Code_Mode_Host_Path:'old.exe'});
  assert.equal(command.exe,path.win32.normalize(pinned.executable));
  assert.equal(command.env.CODEX_CODE_MODE_HOST_PATH,path.win32.normalize(pinned.host));
  assert.equal(command.env.CodeX_Code_Mode_Host_Path,undefined);
  fs.renameSync(previous.InstallLocation,previous.InstallLocation+'.removed');
  const next = install('26.1212.2500.0');
  const upgraded = prepareDesktopRuntime(privateDir,next);
  assert.deepEqual(prepareDesktopRuntime(privateDir,next),upgraded);
  assert.equal(fs.readFileSync(pinned.host,'utf8'),'codex-code-mode-host.exe'+previous.Version);
  assert.equal(fs.readFileSync(pinned.executable,'utf8'),'codex.exe'+previous.Version);
  assert.equal(fs.readFileSync(upgraded.host,'utf8'),'codex-code-mode-host.exe'+next.Version);
  assert.deepEqual(fs.readdirSync(path.dirname(pinned.host)).sort(),
    ['codex-code-mode-host.exe','codex-command-runner.exe','codex.exe']);
});

test('incomplete installs and altered cached files cannot become the startup command', t => {
  const {privateDir, cache, install} = fixture(t);
  const desktop = install('26.1212.2500.0');
  const originalHost = path.join(desktop.source,'codex-code-mode-host.exe');
  fs.unlinkSync(originalHost);
  assert.throws(()=>prepareDesktopRuntime(privateDir,desktop),/ENOENT/);
  assert.deepEqual(fs.readdirSync(cache),[]);
  fs.writeFileSync(originalHost,'original');
  const pinned = prepareDesktopRuntime(privateDir,desktop);
  fs.writeFileSync(pinned.host,'modified');
  assert.throws(()=>prepareDesktopRuntime(privateDir,desktop),/differ/);
  assert.throws(()=>prepareDesktopRuntime(privateDir,{...desktop,Version:'../other'}),/version/);
  assert.equal(isAllowedKitPath('deploy/windows/desktop-runtime.mjs'),true);
  assert.equal(isAllowedKitPath('deploy/windows/private/desktop-runtime/26.1212.2500.0/app/resources/codex.exe'),false);
});

test('cleanup protects the active owner, the Bridge, a previous version and unrelated directories', t => {
  const {privateDir, cache, install} = fixture(t);
  const versions = Array.from({length:5}, (_,i) => prepareDesktopRuntime(privateDir,install('26.1000.'+i+'.0')));
  fs.writeFileSync(path.join(privateDir,'bridge.child.json'),JSON.stringify({runtimeVersion:versions[0].Version}));
  fs.mkdirSync(path.join(cache,'unrelated'));
  pruneDesktopRuntimes(privateDir,versions[4].Version);
  assert.ok(fs.existsSync(versions[0].host));
  assert.ok(fs.existsSync(versions[4].host));
  assert.ok(fs.existsSync(path.join(cache,'unrelated')));
  assert.ok(versions.filter(v=>fs.existsSync(v.host)).length<=3);
});
