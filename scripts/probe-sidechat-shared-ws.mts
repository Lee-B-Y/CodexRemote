import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { AppServerBridge } from '../apps/server/src/app-server-bridge.ts';
import { loadConfig } from '../apps/server/src/config.ts';
import { SideChatCreationStore, createSharedOwnerSideChat } from '../apps/server/src/sidechat-creation.ts';

// Isolated capability probe: never reads auth.json or writes user CODEX_HOME,
// never controls Desktop, and rejects every model/turn RPC before transport.
const binary = 'C:/Program Files/WindowsApps/OpenAI.Codex_26.1111.9664.0_x64__2p2nqsd0c76g0/app/resources/codex.exe';
const directory = resolve('evidence', `sidechat-shared-ws-${randomUUID()}`);
const codexHome = join(directory, 'home'), project = join(directory, 'project');
await mkdir(codexHome, { recursive: true }); await mkdir(project);
const listener = createServer();
await new Promise<void>((done, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', done); });
const port = (listener.address() as {port:number}).port;
await new Promise<void>((done, reject) => listener.close(error => error ? reject(error) : done()));
const url = `ws://127.0.0.1:${port}`;
const calls: { client: string; method: string; params?: unknown }[] = [];
const report: Record<string, any> = { directory, codexHome, url, binary, version: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), startedAt: new Date().toISOString(), calls };
const server = spawn(binary, ['-c', 'features.code_mode_host=true', 'app-server', '--listen', url], {
  cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, CODEX_HOME: codexHome, CODEX_SQLITE_HOME: join(codexHome, 'sqlite'), CODEX_APP_SERVER_WS_URL: undefined, CODEX_APP_SERVER_FORCE_CLI: undefined, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined },
});
report.pid = server.pid;
let diagnostic = ''; server.stderr.on('data', chunk => { diagnostic = (diagnostic + String(chunk)).slice(-20_000); });
server.stdout.on('data', () => {});
const exited = new Promise<void>((done, reject) => { server.once('error', reject); server.once('exit', (code, signal) => { report.exit = { code, signal }; done(); }); });
const sockets: WebSocket[] = [];
let bridge: AppServerBridge | undefined;
async function connect(name: string) {
  let socket: WebSocket | undefined;
  const until = Date.now() + 12_000;
  while (!socket) {
    try {
      const candidate = new WebSocket(url);
      await new Promise<void>((done, reject) => { candidate.once('open', done); candidate.once('error', reject); });
      socket = candidate;
    } catch (error) { if (Date.now() >= until) throw error; await new Promise(done => setTimeout(done, 100)); }
  }
  sockets.push(socket);
  let nextId = 1;
  const pending = new Map<number, { done: (value: any) => void; fail: (error: Error) => void }>();
  socket.on('message', raw => {
    const value = JSON.parse(String(raw));
    const item = pending.get(value.id); if (!item) return;
    pending.delete(value.id);
    if (value.error) item.fail(Error(`${value.error.message} (${value.error.code})`)); else item.done(value.result);
  });
  const request = async (method: string, params: Record<string, unknown>) => {
    if (method.startsWith('turn/') || /sample|goal\/set|queue\/start/.test(method)) throw Error(`Forbidden model RPC: ${method}`);
    calls.push({ client: name, method, params });
    const id = nextId++;
    return new Promise<any>((done, fail) => {
      const timeout = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 15_000);
      pending.set(id, { done: value => { clearTimeout(timeout); done(value); }, fail: error => { clearTimeout(timeout); fail(error); } });
      socket!.send(JSON.stringify({ id, method, params }));
    });
  };
  const initialized = await request('initialize', { clientInfo: { name: `codex-mobile-shared-ws-${name}`, title: `Isolated ${name}`, version: '0.0.0' }, capabilities: { experimentalApi: true } });
  if (resolve(initialized.codexHome) !== resolve(codexHome)) throw Error('Isolated CODEX_HOME mismatch');
  socket.send(JSON.stringify({ method: 'initialized' }));
  return { request, socket, initialized };
}
try {
  const a = await connect('A');
  report.clientAInitialize = a.initialized;
  bridge = new AppServerBridge({ codexBin: binary, websocketUrl: url, expectedCodexHome: codexHome });
  const rawRequest = bridge.request.bind(bridge);
  bridge.request = async (method, params) => {
    if (method.startsWith('turn/') || /sample|goal\/set|queue\/start/.test(method)) throw Error(`Forbidden model RPC: ${method}`);
    calls.push({ client: 'B-ProductionBridge', method, params });
    return rawRequest(method, params);
  };
  await bridge.start();
  const parent = await a.request('thread/start', { cwd: project, historyMode: 'paginated', ephemeral: false, sandbox: 'read-only', approvalPolicy: 'on-request', excludeTurns: true });
  if (parent.thread.historyMode !== 'paginated') throw Error('Parent is not paginated');
  report.parentId = parent.thread.id;
  await a.request('thread/name/set', { threadId: parent.thread.id, name: 'Isolated shared-owner WS probe (no model)' });
  report.parentLoadedBeforeFork = await a.request('thread/loaded/list', {});
  const config = loadConfig({ CMR_TOKEN: randomUUID() + randomUUID(), CODEX_HOME: codexHome, CODEX_BIN: binary, CMR_STATE_DIRECTORY: join(directory, 'state'), CMR_APP_SERVER_WS_URL: url });
  const store = await SideChatCreationStore.create(join(directory, 'sidechat-creations.json'));
  const clientRequestId = randomUUID(); report.clientRequestId = clientRequestId;
  const deps = {
    parentContext: { ...parent.thread, latestModel: parent.model, latestReasoningEffort: parent.reasoningEffort, currentPermissions: { sandboxPolicy: parent.sandbox, approvalPolicy: parent.approvalPolicy, approvalsReviewer: parent.approvalsReviewer, runtimeWorkspaceRoots: parent.runtimeWorkspaceRoots } },
    request: (method: string, params: Record<string, unknown>) => bridge!.request(method, params),
    isDesktopOwned: (id: string) => id === parent.thread.id,
  };
  // Client A stands in for the source writer; no claim of Desktop UI adoption.
  const child = await createSharedOwnerSideChat(config, parent.thread.id, clientRequestId, store, deps);
  report.childId = child.thread.id; report.child = child.thread; report.creation = store.findChild(String(child.thread.id));
  if (child.thread.attachedToThreadId !== parent.thread.id || child.thread.forkedFromId !== parent.thread.id || child.thread.ephemeral === true) throw Error('Persistent native relationship missing');
  report.parentReadAfterFork = (await a.request('thread/read', { threadId: parent.thread.id, includeTurns: false })).thread;
  report.loadedAfterFork = await a.request('thread/loaded/list', {});
  report.attached = await bridge.request('thread/list', { attachedToThreadId: parent.thread.id, useStateDbOnly: true, limit: 100 });
  await bridge.stopAndWait();
  report.parentReadAfterClientBClosed = (await a.request('thread/read', { threadId: parent.thread.id, includeTurns: false })).thread;
  const reopenedStore = await SideChatCreationStore.create(join(directory, 'sidechat-creations.json'));
  await bridge.start();
  const recovered = await createSharedOwnerSideChat(config, parent.thread.id, clientRequestId, reopenedStore, deps);
  report.sameIdAfterClientReconnect = recovered.thread.id === child.thread.id;
  report.forkCount = calls.filter(call => call.method === 'thread/fork').length;
  report.injectCount = calls.filter(call => call.method === 'thread/inject_items').length;
  if (!report.creation.roleEvidenceConfirmed || !report.creation.sharedOwnerConfirmed || report.creation.exitConfirmed === true || !report.sameIdAfterClientReconnect || report.forkCount !== 1 || report.injectCount !== 1) throw Error('Shared-owner role or idempotency proof failed');
  report.ok = true;
} catch (error) { report.ok = false; report.error = String(error); }
finally {
  for (const socket of sockets) socket.terminate();
  await bridge?.stopAndWait();
  if (server.exitCode === null) server.kill('SIGTERM');
  await exited;
  report.diagnostic = diagnostic; report.finishedAt = new Date().toISOString();
  const file = join(directory, 'report.json'); await writeFile(file, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: report.ok, file, parentId: report.parentId, childId: report.childId, error: report.error, exit: report.exit }));
}
if (!report.ok) process.exitCode = 1;
