import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { KIT_WINDOWS_FILES, isAllowedKitPath } from '../deploy/windows/shared-host-helpers.mjs';

const projectRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export function collectKitFiles({root=projectRoot,node=process.execPath,nodeLicense,serverDist=path.join(root,'apps/server/dist')}={}){
  if(!nodeLicense)throw Error('Provide the license belonging to the packaged Node runtime with --node-license');
  const entries=[];
  function add(source,destination){
    if(!isAllowedKitPath(destination))throw Error('Kit allowlist rejected '+destination);
    const info=fs.lstatSync(source);
    if(info.isSymbolicLink())throw Error('Nested links are forbidden in the Windows kit: '+destination);
    if(!info.isFile())throw Error('Expected a regular kit file: '+destination);
    entries.push({source,destination});
  }
  function tree(source,prefix){
    if(fs.lstatSync(source).isSymbolicLink())throw Error('Nested links are forbidden in the Windows kit: '+prefix);
    for(const entry of fs.readdirSync(source,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const sourceFile=path.join(source,entry.name),destination=prefix+'/'+entry.name;
      if(entry.isSymbolicLink())throw Error('Nested links are forbidden in the Windows kit: '+destination);
      if(entry.isDirectory())tree(sourceFile,destination);else add(sourceFile,destination);
    }
  }
  for(const filename of KIT_WINDOWS_FILES)add(path.join(root,'deploy/windows',filename),'deploy/windows/'+filename);
  add(path.join(root,'LICENSE'),'LICENSE');
  for(const filename of ['shared-domain-windows.md','shared-domain-cloud.md'])add(path.join(root,'docs',filename),'docs/'+filename);
  add(path.join(root,'apps/server/package.json'),'apps/server/package.json');
  tree(serverDist,'apps/server/dist');
  tree(path.join(root,'node_modules/ws'),'node_modules/ws');
  // npm workspaces can be junctions: unfold this one package, never copy its src or workspace link.
  const protocol=fs.realpathSync(path.join(root,'node_modules/@codex-mobile/protocol'));
  if(JSON.parse(fs.readFileSync(path.join(protocol,'package.json'),'utf8')).name!=='@codex-mobile/protocol')throw Error('Unexpected protocol package');
  add(path.join(protocol,'package.json'),'node_modules/@codex-mobile/protocol/package.json');
  tree(path.join(protocol,'dist'),'node_modules/@codex-mobile/protocol/dist');
  add(path.resolve(node),'runtime/node.exe');add(path.resolve(nodeLicense),'runtime/LICENSE');
  return entries.sort((a,b)=>a.destination.localeCompare(b.destination));
}
function packageKit(options){
  const root=options.root??projectRoot,node=options.node??process.execPath,nodeLicense=options.nodeLicense;
  const version=spawnSync(node,['--version'],{encoding:'utf8',windowsHide:true,timeout:10000});
  if(version.status!==0||!/^v24\./.test(version.stdout.trim()))throw Error('Package the existing tested Node 24 executable');
  const signature=Buffer.alloc(2),fd=fs.openSync(node,'r');try{fs.readSync(fd,signature,0,2,0);}finally{fs.closeSync(fd);}
  if(signature.toString('ascii')!=='MZ')throw Error('Expected the Windows Node executable');
  const entries=collectKitFiles({root,node,nodeLicense});
  const output=path.resolve(options.out??path.join(root,'artifacts/windows'));
  fs.mkdirSync(output,{recursive:true});
  const name='codexremote-windows-host-'+new Date().toISOString().replace(/[-:.]/g,'').replace('Z','')+'-'+randomBytes(3).toString('hex');
  const directory=path.join(output,name),zip=directory+'.zip';
  fs.mkdirSync(directory);
  const manifest=[];
  for(const entry of entries){
    const target=path.join(directory,entry.destination);fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.copyFileSync(entry.source,target,fs.constants.COPYFILE_EXCL);
    const contents=fs.readFileSync(target);
    if(entry.destination!=='runtime/node.exe'&&/-----BEGIN (?:OPENSSH |RSA |EC |ED25519 )?PRIVATE KEY-----/.test(contents.toString('utf8')))throw Error('Private key material detected in kit file '+entry.destination);
    manifest.push({path:entry.destination,bytes:contents.length,sha256:createHash('sha256').update(contents).digest('hex')});
  }
  const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  // Paths travel as JSON on stdin; no shell interpolation and no archive of the source tree.
  const script="$ErrorActionPreference='Stop'; $p=[Console]::In.ReadToEnd() | ConvertFrom-Json; Compress-Archive -LiteralPath $p.directory -DestinationPath $p.zip -CompressionLevel Optimal";
  const result=spawnSync(powershell,['-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({directory,zip}),encoding:'utf8',windowsHide:true,timeout:180000});
  if(result.status!==0)throw Error('ZIP creation failed: '+result.stderr.trim());
  const zipBytes=fs.readFileSync(zip),sha256=createHash('sha256').update(zipBytes).digest('hex');
  const manifestPath=directory+'.manifest.json';
  fs.writeFileSync(manifestPath,JSON.stringify({schemaVersion:1,nodeVersion:version.stdout.trim(),zip:path.basename(zip),sha256,files:manifest},null,2)+'\n',{flag:'wx'});
  return {zip,sha256,manifest:manifestPath,fileCount:manifest.length};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const options={};
    for(let i=2;i<process.argv.length;i+=2){
        const name={'--node':'node','--node-license':'nodeLicense','--out':'out','--server-dist':'serverDist'}[process.argv[i]];
      if(!name||!process.argv[i+1])throw Error('Usage: node scripts/package-windows-host.mjs --node <existing-node24.exe> --node-license <Node-LICENSE> [--out <directory>]');
      options[name]=process.argv[i+1];
    }
    process.stdout.write(JSON.stringify(packageKit(options),null,2)+'\n');
  }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
