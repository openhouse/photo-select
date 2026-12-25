// Local, rebuildable Finder tree. Never write to the journal or live inventory.
import fs, { constants as C } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { check, digest } from '../core/anthropic.js';
import { cloneForHistoricalRead, lock, publishNew, strictClone } from '../storage/native.js';

const dirFlags = C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW;
const stat = file => fs.lstatSync(file, { bigint:true, throwIfNoEntry:false });
const regular = s => s?.isFile() && s.nlink === 1n;
const stamp = s => [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':');
const uid = BigInt(process.getuid());
const owned = s => s?.uid === uid && !(s.mode & 0o077n);
const sourceFlags = C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK;

function directory(dir) {
  const s = stat(dir);
  check(owned(s) && s.isDirectory() && fs.realpathSync(dir) === dir, 'Unsafe Finder directory.');
  return s;
}

function verifyBytes(file, item) {
  const fd = fs.openSync(file, sourceFlags);
  try {
    const s = fs.fstatSync(fd,{bigint:true});
    check(regular(s) && digest(fs.readFileSync(fd)) === item.hash && stamp(s) === stamp(stat(file)),
      'Finder image changed. Preserve edits separately and inspect the tree.');
    return stamp(s);
  } finally { fs.closeSync(fd); }
}

function space(root, reserve) {
  const s = fs.statfsSync(root);
  check(s.bavail * s.bsize > reserve, 'Finder disk reserve reached.');
}

// Always create a new inode. A resumed, previously unobserved file must prove
// its bytes. New native clones inherit the verified input generation.
async function fileImage(parent, destDir, item, known, copy, counts, reserve) {
  const dest = path.join(destDir.path,item.filename);
  const expected = parent === item.path ? item.stamp : known.get(parent);
  const existing = stat(dest);
  if (existing) {
    const source = stat(parent);
    check(regular(source) && expected === stamp(source), 'Finder input changed.');
    check(regular(existing), 'Refusing linked or non-file Finder output.');
    if (known.get(dest) !== stamp(existing)) known.set(dest,verifyBytes(dest,item));
    return;
  }
  const fd = fs.openSync(parent,sourceFlags);
  try {
    const s = fs.fstatSync(fd,{bigint:true});
    check(regular(s) && expected && stamp(s) === expected, 'Finder input changed.');
    if (!copy && process.platform === 'darwin') {
      cloneForHistoricalRead(fd,destDir.fd,item.filename);
    } else {
      const stage = path.join(destDir.path,'.partial-'+randomUUID());
      if (copy) {
        space(destDir.path,reserve+Number(s.size));
        fs.copyFileSync(parent,stage,C.COPYFILE_EXCL);
      } else await strictClone(parent,stage);
      verifyBytes(stage,item);
      await publishNew(stage,dest);
    }
    const t = stat(dest);
    check(regular(t) && s.size === t.size && (s.ino !== t.ino || s.dev !== t.dev) &&
      stamp(stat(parent)) === expected, 'Unexpected Finder file generation.');
    known.set(dest,stamp(t));
    if (copy) counts.copied++;
    else counts.cloned++;
  } finally { fs.closeSync(fd); }
}

function entries(dir, names, children) {
  for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    if (entry.isFile() && (entry.name === '.DS_Store' || /^\.partial-[0-9a-f-]{36}$/.test(entry.name))) continue;
    check(entry.isFile() ? names.has(entry.name) : entry.isDirectory() && children.includes(entry.name),
      'Unexpected file in the paired Finder selection.');
  }
}

export async function openTree({plan,id,output,copy=false}) {
  const { inv, policy } = plan;
  const reserve = policy.reserveBytes ?? 1024**3;
  const parent = path.dirname(inv.dir || inv.sourceDir);
  check(path.isAbsolute(output) && output === path.resolve(output) && path.dirname(output) === parent &&
    fs.realpathSync(parent) === parent && output !== plan.root && !plan.root.startsWith(output+path.sep) &&
    !output.startsWith(plan.root+path.sep) && output !== inv.dir && output !== inv.sourceDir &&
    output !== inv.archiveDir && !path.basename(output).startsWith('.'), 'Choose an unused sibling of the source.');
  const marker = path.join(output,'.pair-finder.json');
  const identity = JSON.stringify({version:1,plan:id,copy});
  if (!stat(output)) {
    fs.mkdirSync(output,{mode:0o700});
    fs.writeFileSync(marker,identity,{mode:0o600,flag:'wx'});
  }
  const initial = directory(output);
  check(owned(stat(marker)) && regular(stat(marker)) && fs.readFileSync(marker,'utf8') === identity,
    'Output is not this selection. Choose an unused sibling.');
  const handle = await fs.promises.open(output,dirFlags);
  if (!await lock(handle,{wait:false})) {
    await handle.close();
    throw Error('A Finder writer already owns this selection.');
  }
  const known = new Map(), filed = new Set(), seals = new Map();
  let lastAudit = 0;

  async function sync(levels,{verify=false,progress}={}) {
    const counts = {cloned:0,copied:0,levels:[]};
    const audit = verify || !lastAudit || Date.now()-lastAudit >= 900000 ||
      levels.some(l=>l.seal && !seals.has(l.level));
    const root = directory(output);
    check(root.ino===initial.ino && root.dev===initial.dev && fs.readFileSync(marker,'utf8')===identity,
      'Finder ownership changed.');
    let base=output, previous;
    for (const [round,level] of levels.entries()) {
      const n=level.level, archive='_level-'+String(n).padStart(3,'0');
      check(n===inv.level+round && (!round || (previous && previous.size===level.input.length &&
        level.input.every(item=>previous.has(item.id)))), 'Unsealed or different parent selection.');
      const full = audit;
      const files = new Set(), keeps = new Set(), asides = new Set(), next = new Set();
      const start = {level:n,keep:0,aside:0,total:level.input.length,sealed:false};
      const dirs = [];
      try {
        directory(base);
        for (const name of [archive,'_keep','_aside']) {
          const dir=path.join(base,name);
          if (!stat(dir)) fs.mkdirSync(dir,{mode:0o700});
          directory(dir);
          dirs.push({path:dir,fd:fs.openSync(dir,dirFlags)});
        }
        const [all,yes,no] = dirs;
        let checked=0;
        for (const group of level.groups) {
          const key=n+'-'+group.index;
          const write=full || !filed.has(key);
          if (write && checked++%25===0) {
            space(output,reserve);
            if (checked>1) { progress?.({...start}); await setImmediate(); }
          }
          for (const keep of [true,false]) for (const item of keep?group.keep:group.aside) {
            const name=item.filename;
            check(name===path.basename(name) && !name.startsWith('.') && !files.has(name) &&
              item.path===path.join(inv.archiveDir,name) && item.id===digest(name), 'Unexpected image identity.');
            files.add(name);
            if (keep) { keeps.add(name);next.add(item.id);start.keep++; }
            else { asides.add(name);start.aside++; }
            if (!write) continue;
            const src=round?path.join(base,name):item.path;
            await fileImage(src,all,item,known,copy,counts,reserve);
            await fileImage(path.join(all.path,name),keep?yes:no,item,known,copy,counts,reserve);
          }
          filed.add(key);
        }
        if (full) {
          entries(all.path,files,[]);
          entries(no.path,asides,[]);
          entries(yes.path,keeps,round+1<levels.length?
            ['_level-'+String(n+1).padStart(3,'0'),'_keep','_aside']:[]);
        }
        if (level.seal) {
          check(files.size===level.input.length && (!seals.has(n) || seals.get(n)===level.seal),
            'Incomplete or changed final selection.');
          seals.set(n,level.seal);
          start.sealed=true;
        }
        previous=level.seal?next:null;
        base=yes.path;
        counts.levels.push(start);
      } finally { for(const dir of dirs)fs.closeSync(dir.fd); }
    }
    if (audit) lastAudit=Date.now();
    return counts;
  }
  function report(text) {
    const now=directory(output);
    check(now.dev===initial.dev && now.ino===initial.ino, 'Finder folder changed.');
    const target=path.join(output,'Selection progress.txt');
    const old=stat(target);
    check(!old || (owned(old) && regular(old) && fs.readFileSync(target,'utf8').startsWith('Photo Select · ')),
      'Unrelated progress file.');
    const stage=path.join(output,'.progress-'+randomUUID());
    fs.writeFileSync(stage,text,{mode:0o600,flag:'wx'});
    fs.renameSync(stage,target);
  }
  return {sync,report,close:()=>handle.close()};
}
