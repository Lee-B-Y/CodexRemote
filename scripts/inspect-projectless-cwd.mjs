import fs from 'node:fs';
const fd=fs.openSync(process.argv[2], 'r');
const prefix=Buffer.alloc(16); fs.readSync(fd,prefix,0,16,0);
const header=Buffer.alloc(prefix.readUInt32LE(12)); fs.readSync(fd,header,0,header.length,16);
const tree=JSON.parse(header.toString()),base=8+prefix.readUInt32LE(4);
function walk(node,path='') {
  for (const [name,value] of Object.entries(node.files??{})) {
    const file=path+'/'+name;
    if(value.files) { walk(value,file); continue; }
    if(!file.endsWith('.js')||!value.offset||value.size>25000000) continue;
    const buffer=Buffer.alloc(value.size);fs.readSync(fd,buffer,0,value.size,base+Number(value.offset));
    const source=buffer.toString();
    for(const term of process.argv.slice(3)) {
      let at=-1,count=0;
      while((at=source.indexOf(term,at+1))>=0&&count++<3) console.log(JSON.stringify({file,term,snippet:source.slice(Math.max(0,at-500),at+650)}));
    }
  }
}
walk(tree);fs.closeSync(fd);
