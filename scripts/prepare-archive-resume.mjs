// Prepare a legacy archive without opening a provider or writing to the level.
// Only private digest keys are retained outside the photograph directories.
import path from 'node:path';
import {lstat} from 'node:fs/promises';
import {listImages} from '../src/imageSelector.js';
import {Manifest} from '../src/archive/manifest.js';
import {openProofs} from '../src/storage/archiveProof.js';
import {verifyArchiveBytes} from '../src/storage/materialize.js';

if (process.argv.length!==3 || !/^_level-\d+$/.test(path.basename(process.argv[2])))
  throw Error('Usage: node scripts/prepare-archive-resume.mjs /path/to/_level-001');
const level=path.resolve(process.argv[2]);
if (!(await lstat(level)).isDirectory() || !(await lstat(path.join(level,'.ps-manifest.jsonl'))).isFile())
  throw Error('Expected an existing archive with a regular manifest.');
const root=path.dirname(level);
const manifest=new Manifest(level);
await manifest.load();
const proofs=await openProofs(level);
if (!proofs) throw Error('A private macOS archive cache is required.');
const files=await listImages(root);
let cursor=0,verified=0,failed=0,absent=0,reused=0;
async function worker(){
  while (cursor<files.length) {
    const src=files[cursor++], name=path.basename(src);
    try {
      if (await verifyArchiveBytes(src,path.join(level,name),manifest.get(name) || {},proofs)) reused++;
      verified++;
    } catch (error) {
      if (error.code==='ENOENT' && await lstat(src).then(()=>false,e=>e.code==='ENOENT')) absent++;
      else failed++;
    }
    if ((verified+failed+absent)%5000===0) await proofs.save();
    if ((verified+failed+absent)%1000===0) console.log(JSON.stringify({verified,reused,failed,absent,total:files.length}));
  }
}
await Promise.all([worker(),worker()]);
await proofs.save();
console.log(JSON.stringify({verified,reused,failed,absent,total:files.length}));
if (failed) process.exitCode=1;
