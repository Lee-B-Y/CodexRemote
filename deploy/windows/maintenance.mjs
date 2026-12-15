import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { prepareDesktopRuntime, verifyAppServerSupport } from "./desktop-runtime.mjs";
import { UPDATE_BASE, MAX_MANIFEST, validateManifest, validateArtifact, chooseMaintenance, applyRelease } from "./maintenance-core.mjs";

const windows = path.dirname(fileURLToPath(import.meta.url));
const privateDir = path.join(windows, "private");
const directory = path.join(privateDir, "maintenance");
const read = name => JSON.parse(fs.readFileSync(path.join(directory, name), "utf8").replace(/^\uFEFF/, ""));
const run = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const settings = JSON.parse(fs.readFileSync(path.join(privateDir,"settings.json"),"utf8").replace(/^\uFEFF/, ""));
const publicKey = fs.readFileSync(path.join(windows, "maintenance-release.pub.pem"));
const bridgeUrl = `http://127.0.0.1:${settings.localPort ?? 8787}/health`;
const shared = settings.sharedAppServerOwner === "scheduled-task" && settings.sharedAppServerUrl === "ws://127.0.0.1:8788";

function write(name, object) {
  const dest = path.join(directory,name);
  const temp = dest+"."+randomUUID()+".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(object), {flag:"wx"});
    fs.renameSync(temp,dest);
  } finally {
    fs.rmSync(temp,{force:true});
  }
}
function optional(name, fallback) {
  try { return read(name); }
  catch(error) { if(error.code==="ENOENT")return fallback; throw error; }
}
async function powershell(action, args = []) {
  const {stdout} = await run(path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),
    ["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",path.join(windows,"maintenance-roles.ps1"),"-Action",action,...args],
    {windowsHide:true,timeout:45_000});
  return stdout.trim();
}
const inspect = async role => JSON.parse(await powershell("inspect",["-Role",role]));
const roleAction = async (action, role) => powershell(action,["-Role",role]);
async function fetchBounded(url, limit) {
  const response = await fetch(url,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(90_000)});
  if (!response.ok || !response.body) throw Error("Update download returned HTTP "+response.status);
  let size=0;
  const chunks=[];
  for await (const chunk of response.body) {
    size+=chunk.length;
    if(size>limit) throw Error("Update download exceeds its declared size");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,size);
}
async function stage(release) {
  const versions = path.join(directory,"releases");
  fs.mkdirSync(versions,{recursive:true});
  const dest = path.join(versions,String(release.sequence));
  if (fs.existsSync(dest)) {
    if(fs.readFileSync(path.join(dest,"artifact.sha256"),"utf8")!==release.sha256)throw Error("An immutable release differs from the cached version");
    return;
  }
  const scratch = fs.mkdtempSync(path.join(directory,"download-"));
  try {
    const bytes = await fetchBounded(new URL(release.artifact,UPDATE_BASE),release.bytes);
    validateArtifact(release,bytes);
    const archive = path.join(scratch,"release.zip");
    const extracted = path.join(scratch,"content");
    fs.writeFileSync(archive,bytes,{flag:"wx"});
    fs.mkdirSync(extracted);
    await powershell("extract",["-Archive",archive,"-Destination",extracted]);
    for (const entry of ["apps/server/dist/index.js","deploy/windows/supervisor.mjs","node_modules/ws/index.js"])
      if(!fs.statSync(path.join(extracted,entry)).isFile())throw Error("Release file is missing: "+entry);
    fs.writeFileSync(path.join(extracted,"artifact.sha256"),release.sha256,{flag:"wx"});
    fs.renameSync(extracted,dest);
  } finally {
    fs.rmSync(scratch,{recursive:true,force:true});
  }
}
async function bridgeHealth() {
  try {
    const res=await fetch(bridgeUrl,{redirect:"error",signal:AbortSignal.timeout(2500)});
    return await res.json();
  } catch { return null; }
}
async function withAppServer(callback) {
  const socket = new WebSocket("ws://127.0.0.1:8788");
  let next=0;
  const pending=new Map();
  const cancel=error=>{for(const entry of pending.values())entry.reject(error);pending.clear();};
  const timer=setTimeout(()=>{cancel(Error("App Server probe timed out"));socket.close();},5000);
  try {
    await new Promise((resolve,reject)=>{
      socket.addEventListener("open",resolve,{once:true});
      socket.addEventListener("error",()=>reject(Error("App Server unavailable")),{once:true});
      socket.addEventListener("close",()=>reject(Error("App Server closed")),{once:true});
    });
    socket.addEventListener("close",()=>cancel(Error("App Server closed")));
    socket.addEventListener("message",event=>{
      const value=JSON.parse(event.data);
      const entry=pending.get(value.id);
      if(!entry)return;
      pending.delete(value.id);
      if(value.error)entry.reject(Error("App Server rejected the readiness probe"));
      else entry.resolve(value.result);
    });
    const rpc=(method,params)=>new Promise((resolve,reject)=>{
      const id=++next;
      pending.set(id,{resolve,reject});
      socket.send(JSON.stringify({id,method,params}));
    });
    await rpc("initialize",{clientInfo:{name:"codexremote-maintenance",version:"1"},capabilities:{experimentalApi:true}});
    socket.send(JSON.stringify({method:"initialized"}));
    return await callback(rpc);
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}
async function sharedIdle() {
  return withAppServer(async rpc=>{
    let cursor;
    const seen=new Set();
    do {
      const page=await rpc("thread/loaded/list",{limit:50,cursor});
      if(!Array.isArray(page.data) || page.data.length>50)return false;
      for(let offset=0;offset<page.data.length;offset+=8){
        const statuses=await Promise.all(page.data.slice(offset,offset+8).map(async threadId=>{
          const {thread}=await rpc("thread/read",{threadId,includeTurns:false});
          return thread?.id===threadId && thread.status?.type==="idle";
        }));
        if(statuses.includes(false))return false;
      }
      cursor=page.nextCursor;
      if(cursor&&(seen.has(cursor)||seen.size>=20))return false;
      seen.add(cursor);
    }while(cursor);
    return true;
  });
}
async function quiet(bridge, owner) {
  if(!bridge.desktopClosed || bridge.activeSockets<0)return false;
  if(owner?.listener===1 && !(await sharedIdle().catch(()=>false)))return false;
  if(owner?.listener>1)return false;
  if(!bridge.listener)return true;
  const health=await bridgeHealth();
  if(health?.windowsMaintenance?.paused)return health.windowsMaintenance.idle===true;
  // Bootstrap from the original Bridge only in shared mode, with no phone connected.
  return shared && owner?.listener===1 && bridge.activeSockets===0;
}
async function ensureOwner(versionPath) {
  for(let attempt=0;attempt<10;attempt++){
    const info=await inspect("appserver");
    if(info.listener===1 && info.listenerPath?.toLowerCase()===versionPath.toLowerCase())
      if(await withAppServer(async()=>true).catch(()=>false))return;
    await sleep(1100);
  }
  throw Error("Current Appx failed to start the shared App Server");
}
async function waitForBridge(sequence) {
  for(let attempt=0;attempt<25;attempt++){
    const health=await bridgeHealth();
    if(health?.ok===true && (health.windowsReleaseSequence??0)===sequence)return;
    await sleep(800);
  }
  throw Error("Bridge health check did not recover");
}
async function switchBridge(sequence) {
  const info=await inspect("bridge");
  if(info.listener || info.managedTask)await roleAction("stop","bridge");
  write("active.json",{sequence});
  await roleAction("start","bridge");
}
async function main() {
  fs.mkdirSync(directory,{recursive:true});
  const state=optional("state.json",{active:0,highest:0});
  if(!Number.isSafeInteger(state.active)||!Number.isSafeInteger(state.highest)||state.active<0||state.highest<state.active||
    (state.pending!==undefined&&state.pending!==state.highest))throw Error("Invalid maintenance journal");
  if(process.argv[2]==="--check"){
    const release=validateManifest(await fetchBounded(new URL("latest.json",UPDATE_BASE),MAX_MANIFEST),publicKey);
    console.log(JSON.stringify({verified:release.sequence,version:release.version,bridge:await inspect("bridge")}));
    return;
  }
  let release=null;
  try {
    release=validateManifest(await fetchBounded(new URL("latest.json",UPDATE_BASE),MAX_MANIFEST),publicKey);
    if(release.sequence>state.highest)await stage(release);
  } catch(error) {
    release=null;
    console.warn("Release check deferred: "+error.message);
  }
  const bridge=await inspect("bridge");
  const owner=shared?await inspect("appserver"):null;
  const ownerPending=optional("owner-repair.json",null);
  if(ownerPending && !owner?.listener) {
    if(!owner)throw Error("Shared owner is no longer configured");
    await roleAction("start","appserver");
    await ensureOwner(owner.cli);
    fs.rmSync(path.join(directory,"owner-repair.json"),{force:true});
    return;
  }
  if(ownerPending && owner.listener===1 && owner.listenerPath?.toLowerCase()===owner.cli.toLowerCase())
    fs.rmSync(path.join(directory,"owner-repair.json"),{force:true});
  if(state.pending && !bridge.listener){
    write("active.json",{sequence:state.active});
    await roleAction("start","bridge");
    await waitForBridge(state.active);
    write("state.json",{active:state.active,highest:state.highest});
    return;
  }
  const ownerDrift=Boolean(owner?.managedTask && owner.listener===1 && owner.codeModePresent &&
    owner.listenerPath && owner.listenerPath.toLowerCase()!==owner.cli.toLowerCase());
  if(!state.pending && !ownerDrift && !(release?.sequence>state.highest))return;
  if(!bridge.desktopClosed){console.log("Update staged, waiting for Codex Desktop to exit");return;}
  // Fail before pausing the Bridge or stopping a healthy owner on a partial Store update.
  if(ownerDrift){
    const runtime=prepareDesktopRuntime(privateDir,{Version:owner.desktopVersion,InstallLocation:owner.installLocation});
    verifyAppServerSupport(runtime);
    if(runtime.executable.toLowerCase()!==owner.cli.toLowerCase())throw Error("Runtime preflight path mismatch");
  }
  write("lease.json",{expires:Date.now()+180_000});
  try {
    await sleep(600);
    const freshBridge=await inspect("bridge");
    const freshOwner=shared?await inspect("appserver"):null;
    const idle=await quiet(freshBridge,freshOwner);
    if(!idle){console.log("Waiting for Codex requests to finish");return;}
    if(state.pending){
      await switchBridge(state.active);
      await waitForBridge(state.active);
      write("state.json",{active:state.active,highest:state.highest});
      return;
    }
    const actions=chooseMaintenance({release,highest:state.highest,desktopClosed:freshBridge.desktopClosed,quiet:idle,ownerDrift});
    if(actions.includes("appserver") && freshOwner.listenerPath?.toLowerCase()!==freshOwner.cli.toLowerCase()){
      if(!freshOwner.managedTask || !freshOwner.codeModePresent || freshOwner.listener!==1 ||
          freshOwner.cli!==owner.cli || freshOwner.listenerPath!==owner.listenerPath)
        throw Error("Desktop or shared listener changed during maintenance");
      write("owner-repair.json",{target:freshOwner.desktopVersion});
      await roleAction("stop","appserver");
      await roleAction("start","appserver");
      await ensureOwner(freshOwner.cli);
      fs.rmSync(path.join(directory,"owner-repair.json"),{force:true});
    }
    if(actions.includes("bridge")){
      if(!(await inspect("bridge")).desktopClosed)return;
      await applyRelease(state,release.sequence,{
        save:value=>write("state.json",value),
        switchTo:switchBridge,
        verify:waitForBridge,
      });
      console.log("Installed CodexRemote "+release.version);
    }
  } finally {
    fs.rmSync(path.join(directory,"lease.json"),{force:true});
  }
}

try { await main(); }
catch(error) { console.error("Maintenance deferred: "+error.message);process.exitCode=1; }
