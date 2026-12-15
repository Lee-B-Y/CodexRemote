import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { validateDesktop } from './shared-host-helpers.mjs';

const cli = 'codex.exe';
const host = 'codex-code-mode-host.exe';
const companions = ['codex-command-runner.exe', 'codex-windows-sandbox-service.exe',
  'codex-windows-sandbox-setup.exe', 'rg.exe'];

// Copy only the bytes. Windows CopyFile can fail when it also tries to
// transfer Store package metadata to a normal directory.
function digest(file, destination) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  let output;
  try {
    if (destination) output = fs.openSync(destination, 'wx');
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let size;
    while ((size = fs.readSync(fd, chunk)) > 0) {
      hash.update(chunk.subarray(0, size));
      if (destination) {
        for (let offset = 0; offset < size;)
          offset += fs.writeSync(output, chunk, offset, size - offset);
      }
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
    if (output !== undefined) fs.closeSync(output);
  }
}

function checkDirectory(dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw Error('Expected a real runtime directory: ' + dir);
}

function resources(dir) {
  return path.join(dir, 'app', 'resources');
}

// The store may remove a package while an older app-server still has active turns.
// A fully verified directory is published once. Never replace a running version's files.
export function prepareDesktopRuntime(privateDir, desktop) {
  validateDesktop({desktopVersion: desktop.Version});
  const source = resources(desktop.InstallLocation);
  const files = [cli, host, ...companions.filter(name => fs.existsSync(path.join(source, name)))];
  const expected = new Map();
  const cache = path.join(privateDir, 'desktop-runtime');
  fs.mkdirSync(cache, {recursive: true});
  checkDirectory(cache);
  const version = path.join(cache, desktop.Version);
  function verify(root) {
    for (const directory of [root, path.join(root, 'app'), resources(root)]) checkDirectory(directory);
    const entries = fs.readdirSync(resources(root), {withFileTypes:true});
    if (entries.length !== expected.size || entries.some(entry =>
      !entry.isFile() || !expected.has(entry.name) ||
      digest(path.join(resources(root), entry.name)) !== expected.get(entry.name))) {
      throw Error('Desktop runtime contents differ from the installed package: ' + root);
    }
  }
  if (!fs.existsSync(version)) {
    const scratch = fs.mkdtempSync(path.join(cache, '.staging-'));
    try {
      fs.mkdirSync(resources(scratch), {recursive:true});
      for (const name of files)
        expected.set(name, digest(path.join(source, name), path.join(resources(scratch), name)));
      verify(scratch);
      try { fs.renameSync(scratch, version); }
      catch (error) {
        if (!fs.existsSync(version)) throw error;
        verify(version); // A concurrent launcher finished first.
      }
    } finally {
      fs.rmSync(scratch, {recursive:true, force:true});
    }
  } else {
    for (const name of files) expected.set(name, digest(path.join(source, name)));
    verify(version);
  }
  return {Version:desktop.Version, InstallLocation:version,
    executable:path.join(resources(version), cli), host:path.join(resources(version), host)};
}

export function verifyAppServerSupport(runtime) {
  const probe = spawnSync(runtime.executable, ['app-server', '--help'], {
    encoding:'utf8', windowsHide:true, timeout:15000,
    env:{...process.env, CODEX_APP_SERVER_WS_URL:undefined, CODEX_APP_SERVER_FORCE_CLI:undefined,
      CODEX_CODE_MODE_HOST_PATH:runtime.host}
  });
  if (probe.status !== 0 || !probe.stdout.includes('--listen'))
    throw Error('Packaged CLI failed app-server --listen preflight');
}

// Called by the single appserver supervisor only after publishing its new owner.
// Retain one previous release, plus any version still referenced by the Bridge.
export function pruneDesktopRuntimes(privateDir, current) {
  validateDesktop({desktopVersion:current});
  const cache = path.join(privateDir, 'desktop-runtime');
  checkDirectory(cache);
  const keep = new Set([current]);
  const bridge = path.join(privateDir, 'bridge.child.json');
  if (fs.existsSync(bridge)) keep.add(JSON.parse(fs.readFileSync(bridge, 'utf8')).runtimeVersion);
  const previous = fs.readdirSync(cache, {withFileTypes:true})
    .filter(entry => entry.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(entry.name) && entry.name !== current)
    .map(entry => ({name:entry.name, created:fs.statSync(path.join(cache,entry.name)).birthtimeMs}))
    .sort((a,b) => b.created - a.created);
  const allowed = new Set([cli, host, ...companions]);
  for (const entry of previous.slice(1)) {
    if (keep.has(entry.name)) continue;
    const root = path.join(cache, entry.name);
    const dir = resources(root);
    for (const part of [root, path.join(root,'app'), dir]) checkDirectory(part);
    const files = fs.readdirSync(dir, {withFileTypes:true});
    if (!files.every(file => file.isFile() && allowed.has(file.name))) continue;
    // Windows refuses to unlink a running CLI. Leave its siblings intact in that case.
    fs.unlinkSync(path.join(dir,cli));
    for (const file of files) if (file.name !== cli) fs.unlinkSync(path.join(dir,file.name));
    for (const part of [dir,path.join(root,'app'),root]) fs.rmdirSync(part);
  }
}
