// Darwin getattrlist(2). A nonzero ATTR_CMN_GEN_COUNT only compares
// versions of the SAME file. Persist only opaque keys.
import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import koffi from 'koffi';

const darwin = process.platform==='darwin';
const attrs = darwin && koffi.load(null).func('int fgetattrlist(int, const void *, _Out_ void *, size_t, unsigned long)');
const digest = text => createHash('sha256').update(text).digest('hex');
function request(common,volume) {
  const buf=Buffer.alloc(24);
  buf.writeUInt16LE(5);
  buf.writeUInt32LE(0x80000000+common,4);
  buf.writeUInt32LE(volume,8);
  return buf;
}
const generation=request(0x80000,0), volume=request(0,0x80140000);

export function archiveVersion(fd,st) {
  if (!darwin || st.nlink!==1n || st.birthtimeNs<=0n) return;
  const gen=Buffer.alloc(28), vol=Buffer.alloc(56);
  if (attrs(fd,generation,gen,gen.length,0x20) || gen.readUInt32LE()!==28 ||
      !(gen.readUInt32LE(4)&0x80000) || !gen.readUInt32LE(24)) return;
  // ATTR_VOL_UUID and ATTR_VOL_FSTYPENAME with returned-attributes bitmap.
  if (attrs(fd,volume,vol,vol.length,0x20) || vol.readUInt32LE()!==56 ||
      (vol.readUInt32LE(8)&0x140000)!==0x140000 || vol.readUInt32LE(40)!==8 ||
      vol.readUInt32LE(44)!==5 || vol.toString('ascii',48,53)!=='apfs\0' ||
      !vol.subarray(24,40).some(Boolean)) return;
  return [vol.toString('hex',24,40),st.dev,st.ino,st.birthtimeNs,st.size,st.mtimeNs,gen.readUInt32LE(24)].join(':');
}

export const proofKey = (version,ctime,sha) => digest(['pair-v1',version,ctime,sha].join(':'));
const privateEntry = s => s.uid===process.getuid() && !(s.mode&0o077);

// Resolve even a not-yet-created cache through its existing ancestors.
async function resolved(file) {
  try { return await fs.realpath(file); }
  catch (e) {
    if (e.code!=='ENOENT' || file===path.dirname(file)) throw e;
    return path.join(await resolved(path.dirname(file)),path.basename(file));
  }
}

export async function openProofs(levelDir) {
  if (!darwin || process.env.PHOTO_SELECT_HISTORICAL_HASH_SCRATCH) return;
  const root=path.resolve(process.env.PHOTO_SELECT_RESUME_DIR ||
    path.join(os.homedir(),'Library','Caches','photo-select','archive-v1'));
  const file=path.join(root,digest(path.resolve(levelDir))+'.keys');
  const full=process.env.PHOTO_SELECT_FULL_VERIFY==='1';
  let prior=new Set(),target;
  try {
    const selection=await fs.realpath(path.dirname(levelDir));
    target=await resolved(root);
    if (target===selection || target.startsWith(selection+path.sep)) return;
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const parent=await fs.lstat(root);
    if (!parent.isDirectory() || !privateEntry(parent) || await fs.realpath(root)!==target) return;
    if (!full) {
      const h=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        .catch(e=>{if(e.code!=='ENOENT') throw e;});
      if (h) try {
        const s=await h.stat();
        if (!s.isFile() || !privateEntry(s) || s.nlink!==1 || s.size>128*1024*1024) return;
        const lines=(await h.readFile('utf8')).split('\n');
        if (lines.pop()==='' && lines.every(k=>/^[0-9a-f]{64}$/.test(k))) prior=new Set(lines);
      } finally { await h.close(); }
    }
  } catch { return; }
  const next=new Set();
  return {
    has:key=>prior.has(key), remember:key=>next.add(key),
    async save(){
      const stat=await fs.lstat(root);
      if (!stat.isDirectory() || !privateEntry(stat) || await fs.realpath(root)!==target)
        throw Error('Archive cache directory changed');
      // Missing, interrupted or obsolete caches only cause extra reads.
      const temp=file+'.'+randomUUID();
      await fs.writeFile(temp,[...next].join('\n')+'\n',{flag:'wx',mode:0o600});
      await fs.rename(temp,file);
    }
  };
}
