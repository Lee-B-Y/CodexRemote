import fs from 'node:fs';
const p=process.argv[2];if(!p)throw Error('app.asar path required');
const fd=fs.openSync(p,'r'),prefix=Buffer.alloc(16);fs.readSync(fd,prefix,0,16,0);
const header=Buffer.alloc(prefix.readUInt32LE(12));fs.readSync(fd,header,0,header.length,16);
const tree=JSON.parse(header.toString()),base=8+prefix.readUInt32LE(4),out=[];
function walk(n,path=''){for(const [name,v] of Object.entries(n.files??{})){
 const q=path+'/'+name;if(v.files)walk(v,q);
 else if(/\.js$/.test(name)&&v.offset&&v.size<25000000&&/\.vite|build\/|main|ipc/.test(q)){
  const b=Buffer.alloc(v.size);fs.readSync(fd,b,0,v.size,base+Number(v.offset));const s=b.toString();
  for(const term of ['thread-stream-state-changed','thread-follower-start-turn','thread-follower-steer-turn','thread-follower-interrupt-turn','thread-follower-load-complete-history','thread-follower-command-approval-decision','thread-follower-permissions-request-approval-response']){
   let at=-1,count=0;while((at=s.indexOf(term,at+1))>=0&&count++<6)out.push({file:q,term,snippet:s.slice(Math.max(0,at-170),at+600)});
  }
 }
}}
walk(tree);fs.closeSync(fd);fs.mkdirSync('evidence',{recursive:true});fs.writeFileSync('evidence/desktop-static.json',JSON.stringify(out,null,2));console.log(JSON.stringify(out,null,2));
