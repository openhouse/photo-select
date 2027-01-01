// Private, project-scoped, expendable JPEGs. An authoritative commitment is
// required even for the first lookup. No tags, filenames, responses or secrets.
import fs,{constants as C} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {hash} from '../core/peopleSnapshot.js';
import {surrogateSettings} from '../imagePreprocessor.js';

const schema='photo-select-jpeg-v1';
const digest=x=>hash(JSON.stringify(x));
const namePattern=/^[a-f0-9]{64}\.jpg$/;
const within=(a,b)=>a===b||a.startsWith(b+path.sep);
const ordinary=s=>s.isFile()&&s.nlink===1&&!(s.mode&0o077);
const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false});

export function imageStore(ctx,{directory,cap,reserve,off=false}){
  const metrics={hits:0,misses:0,writes:0,invalid:0,evicted:0,bypass:0,cacheBytes:0};
  const entries=new Map(),busy=new Map();
  const root=path.resolve(directory),marker=path.join(root,'.owner');
  const owner=digest([schema,ctx.id]);
  const renderer=digest([schema,surrogateSettings(),process.arch,process.platform,process.versions.node,
    sharp.versions,sharp.simd(),'auto-orient/inside/no-enlarge/mozjpeg/420/no-metadata',
    hash(fs.readFileSync(new URL('../imagePreprocessor.js',import.meta.url)))]);
  const file=item=>path.join(root,digest([renderer,item.hash,item.originalHash??null,
    item.preparedHash,item.preparedBytes])+'.jpg');
  let identity,opened=false;
  function safe(){
    const s=stat(root);
    return s?.isDirectory() && s.dev===identity.dev && s.ino===identity.ino &&
      !(s.mode&0o077) && fs.realpathSync(root)===root;
  }
  function open(){
    if (opened) return !!identity&&safe();
    opened=true;
    if(off||[ctx.plan.inv?.dir,ctx.plan.inv?.sourceDir,ctx.physical?.source,ctx.workingRoot,ctx.plan.root]
      .filter(Boolean).some(d=>within(root,path.resolve(d))&&!(d===ctx.plan.root&&root===path.join(d,'verified-images-v1'))))
      return false;
    if(fs.realpathSync(path.dirname(root))!==path.dirname(root))return false;
    if(!stat(root)){
      fs.mkdirSync(root,{mode:0o700});
      fs.writeFileSync(marker,owner,{mode:0o600,flag:'wx'});
    }
    const s=stat(root);
    if(!s?.isDirectory()||s.mode&0o077||fs.realpathSync(root)!==root||
      (process.getuid && s.uid!==process.getuid()))return false;
    const m=stat(marker);
    if(!m||!ordinary(m)||m.size!==64||fs.readFileSync(marker,'utf8')!==owner)return false;
    const rows=[];
    for(const name of fs.readdirSync(root)){
      if(!namePattern.test(name))continue;
      const f=path.join(root,name),st=stat(f);
      if(st&&ordinary(st))rows.push([f,st]);
    }
    for(const [f,st] of rows.sort((a,b)=>a[1].mtimeMs-b[1].mtimeMs)){
      entries.set(f,st.size);metrics.cacheBytes+=st.size;
    }
    identity=s;
    return true;
  }
  function discard(f){
    const s=stat(f);
    if(s&&(!ordinary(s)||!safe()))return false;
    if(s)fs.unlinkSync(f);
    metrics.cacheBytes-=entries.get(f)??0;
    entries.delete(f);
    return true;
  }
  function prune(target=cap){
    if(!open())return false;
    for(const f of entries.keys()){
      if(metrics.cacheBytes<=target)break;
      if(!busy.has(f)&&discard(f))metrics.evicted++;
    }
    return metrics.cacheBytes<=target;
  }
  async function read(f,item){
    const h=await fs.promises.open(f,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);
    try{
      const s=await h.stat();
      if(!ordinary(s)||s.size!==item.preparedBytes)return;
      const buf=Buffer.alloc(s.size);
      let pos=0;
      while(pos<buf.length){
        const {bytesRead}=await h.read(buf,pos,buf.length-pos,pos);
        if(!bytesRead)return;
        pos+=bytesRead;
      }
      if(hash(buf)===item.preparedHash)return buf;
    } finally {await h.close()}
  }
  function publish(f,bytes){
    if(bytes.length>cap||!safe()||stat(f))return false;
    const d=fs.statfsSync(root);
    if(d.bavail*d.bsize<reserve+bytes.length||!prune(cap-bytes.length))return false;
    const temp=path.join(root,'.partial-'+randomUUID());
    const fd=fs.openSync(temp,'wx',0o600);
    try{
      try{fs.writeFileSync(fd,bytes)}finally{fs.closeSync(fd)}
      if(!safe())return false;
      fs.linkSync(temp,f);
    } finally {if(safe())fs.unlinkSync(temp)}
    entries.set(f,bytes.length);metrics.cacheBytes+=bytes.length;
    return true;
  }
  async function obtain(f,item,render){
    let usable=false;
    try{
      usable=open();
      if(usable&&stat(f)){
        const data=await read(f,item);
        if(data){
          entries.delete(f);entries.set(f,data.length);
          metrics.hits++;
          return data;
        }
        metrics.invalid++;usable=discard(f);
      }
    }catch{usable=false}
    metrics.misses++;
    const bytes=await render();
    // The caller still verifies both commitments and holds any mismatch.
    if(usable&&bytes.length===item.preparedBytes&&hash(bytes)===item.preparedHash){
      try{if(publish(f,bytes)){metrics.writes++;return bytes}}catch{}
    }
    metrics.bypass++;
    return bytes;
  }
  function get(item,render){
    if(off||!item.preparedHash||!Number.isSafeInteger(item.preparedBytes)||item.preparedBytes<=0){
      metrics.bypass++;return render();
    }
    const key=file(item);
    if(!busy.has(key))busy.set(key,obtain(key,item,render).finally(()=>busy.delete(key)));
    return busy.get(key);
  }
  return {file,get,metrics,prune,inspect:()=>open()?{...metrics,entries:entries.size}:null};
}
