// Local enrollment only: no SSH connection, task registration or Desktop launch.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateId, validateNickname, validateRequest, validateResponse, validateDesktop, buildHostSettings } from './shared-host-helpers.mjs';

const directory=path.dirname(fileURLToPath(import.meta.url));
const privateDir=path.join(directory,'private');
function readJson(filename){
  const data=fs.readFileSync(filename,'utf8').replace(/^\uFEFF/,'');
  if(data.length>1024*1024)throw Error('JSON input exceeds size limit');
  try{return JSON.parse(data);}catch{throw Error('Invalid JSON input');}
}
function writeNew(filename,value){
  let fd;
  try{fd=fs.openSync(filename,'wx',0o600);fs.writeFileSync(fd,value);fs.fsyncSync(fd);}
  catch(error){if(fd!==undefined){fs.closeSync(fd);fd=undefined;fs.rmSync(filename,{force:true});}throw error;}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}
function json(value){return JSON.stringify(value,null,2)+'\n';}
function keygen(executable,args){
  const result=spawnSync(executable,args,{encoding:'utf8',windowsHide:true,timeout:20000,stdio:['ignore','pipe','pipe']});
  if(result.error||result.status!==0)throw Error('Local Ed25519 key generation/verification failed; inspect this private directory before retrying');
  return result.stdout.trim().split(/\s+/).slice(0,2).join(' ');
}
function assertPendingDirectory(){
  const stat=fs.lstatSync(privateDir);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Expected a real private directory');
  if(fs.existsSync(path.join(privateDir,'settings.json')))throw Error('This kit already has settings; existing installations are never overwritten');
}
function prepare(input){
  assertPendingDirectory();validateId(input.id);validateNickname(input.nickname);validateDesktop(input.local);
  if(fs.readdirSync(privateDir).length!==0)throw Error('Preparation requires an empty private directory; existing credentials are never reused');
  const keyPath=path.join(privateDir,'id_ed25519');
  keygen(input.local.keygen,['-q','-t','ed25519','-N','','-C','cmr-'+input.id,'-f',keyPath]);
  const publicKey=keygen(input.local.keygen,['-y','-P','','-f',keyPath]);
  const request=validateRequest({schemaVersion:1,id:input.id,nickname:input.nickname,token:randomBytes(32).toString('hex'),publicKey});
  // Settings are generated only after a validated cloud response is imported.
  writeNew(path.join(privateDir,'enrollment.json'),json({schemaVersion:1,account:input.local.account,accountSid:input.local.accountSid,fileRoots:input.local.fileRoots}));
  writeNew(path.join(privateDir,'registration-request.json'),json(request));
  return {id:request.id,nickname:request.nickname,requestPath:path.join(privateDir,'registration-request.json')};
}
function importResponse(input){
  assertPendingDirectory();
  const request=validateRequest(readJson(path.join(privateDir,'registration-request.json')));
  const enrollment=readJson(path.join(privateDir,'enrollment.json'));
  if(enrollment.schemaVersion!==1||enrollment.account!==input.local.account||enrollment.accountSid!==input.local.accountSid)throw Error('Import must run under the same Windows user who prepared this kit');
  const response=validateResponse(readJson(input.responsePath),request);
  const settings=buildHostSettings(request,response,input.local);
  const keyPath=path.join(privateDir,'id_ed25519');
  const keyStat=fs.lstatSync(keyPath);
  if(!keyStat.isFile()||keyStat.isSymbolicLink())throw Error('Expected the locally generated private key');
  if(keygen(input.local.keygen,['-y','-P','','-f',keyPath])!==request.publicKey)throw Error('Private key does not match the original registration request');
  const files=[['known_hosts',response.sshHost+' '+response.sshHostKey+'\n'],['registration-response.json',json(response)]];
  // Refuse partial or duplicate imports. settings.json is the final commit marker.
  for(const name of [...files.map(([name])=>name),'settings.json'])if(fs.existsSync(path.join(privateDir,name)))throw Error('Import output already exists; inspect the pending import instead of overwriting it');
  const created=[];
  try{
    for(const [name,contents] of files){const filename=path.join(privateDir,name);writeNew(filename,contents);created.push(filename);}
    const pending=path.join(privateDir,'settings.'+randomBytes(8).toString('hex')+'.pending');
    writeNew(pending,json(settings));created.push(pending);
    const committed=path.join(privateDir,'settings.json');
    // link publishes a complete file atomically and refuses to replace an existing destination.
    fs.linkSync(pending,committed);created.push(committed);fs.unlinkSync(pending);
  }catch(error){for(const filename of created.reverse())fs.rmSync(filename,{force:true});throw error;}
  return {id:settings.serverId,nickname:settings.nickname,publicUrl:settings.publicUrl,taskPrefix:settings.taskPrefix};
}
try{
  const input=readJson(0);
  const action=process.argv[2];
  if(!['prepare','import'].includes(action))throw Error('Expected prepare or import');
  const result=action==='prepare'?prepare(input):importResponse(input);
  process.stdout.write(json(result));
}catch(error){
  process.stderr.write('Enrollment failed: '+error.message+'\n');process.exitCode=1;
}
