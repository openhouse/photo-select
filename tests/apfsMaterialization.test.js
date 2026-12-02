import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koffi from 'koffi';
import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import { materialize, moveWorkingFile } from '../src/storage/materialize.js';
import { readAssetTag } from '../src/storage/native.js';

const allowed = {policy: 'allow-copy', role: 'album/A', assetId: 'asset-A', resource: 'edited.jpg'};
const failure = code => async () => { throw Object.assign(new Error(code), {code}); };
const conflict = {code: 'ERENDITIONCONFLICT'};
let root, src, dest, journal, stage;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rendition-test-'));
  src = path.join(root, 'source.jpg');
  dest = path.join(root, 'album', 'selected.jpg');
  const key = createHash('sha256').update(path.basename(dest)).digest('hex');
  journal = path.join(path.dirname(dest), '.photo-materialization', key.slice(0, 2), key + '.json');
  stage = journal.replace(/\.json$/, '.stage');
  await fs.writeFile(src, 'first');
});
afterEach(() => fs.rm(root, {recursive:true, force:true}));

describe('editable rendition protocol', () => {
  it.each(['1700000000.123789','-86400.456789'])('preserves fractional modification time %s during an allowed byte copy', async time => {
    await fs.utimes(src,time,time);
    const original = await fs.stat(src,{bigint:true});
    const receipt = await materialize(src,dest,{...allowed,clone:failure('EXDEV')});
    expect(receipt.outcome).toBe('copied');
    const copied = await fs.stat(dest,{bigint:true});
    expect(Math.abs(Number(copied.mtimeNs-original.mtimeNs))).toBeLessThanOrEqual(2000);
  });
  it.skipIf(process.platform !== 'darwin')('confirms tag absence when the native error number is unrecognized', async () => {
    const wrongErrno = vi.spyOn(koffi, 'errno').mockReturnValue(316);
    try {
      expect(readAssetTag(src)).toBeNull();
      expect(() => readAssetTag(path.join(root, 'missing'))).toThrow('Cannot read rendition tag');
      // An oversized but present attribute is an error, even with a stale errno.
      const oversized = spawnSync('/usr/bin/xattr', ['-w', 'com.openhouse.photo-rendition', 'x'.repeat(4200), src]);
      expect(oversized.status).toBe(0);
      expect(() => readAssetTag(src)).toThrow('Cannot read rendition tag');
    } finally { wrongErrno.mockRestore(); }
  });
  it.each(['EXDEV','ENOTSUP'])('allows a full copy only under explicit fallback for %s', async code => {
    const opts = {...allowed, clone:failure(code)};
    await expect(materialize(src, dest, {...opts, policy:'require-clone'})).rejects.toMatchObject({code});
    await expect(fs.stat(dest)).rejects.toMatchObject({code:'ENOENT'});
    const made = await materialize(src, dest, opts);
    expect(made).toMatchObject({outcome:'copied', logicalBytes:5, reason:code});
    expect(await materialize(src, dest, opts)).toMatchObject({outcome:'reused', creationOutcome:'copied', operationId:made.operationId});
    expect(JSON.parse(await fs.readFile(journal)).lastAttempt.outcome).toBe('reused');
    await expect(materialize(src, dest, {...opts, policy:'require-clone'})).rejects.toMatchObject(conflict);
  });

  it.each(['ENOSPC','EACCES'])('keeps the committed destination and reports %s on refresh', async code => {
    const prior = await materialize(src, dest, allowed);
    await fs.writeFile(src, 'later');
    await expect(materialize(src, dest, {...allowed, refresh:true, clone:failure(code)})).rejects.toMatchObject({code});
    expect(await fs.readFile(dest,'utf8')).toBe('first');
    expect(JSON.parse(await fs.readFile(journal))).toMatchObject({current:{operationId:prior.operationId}, lastAttempt:{code, outcome:'failed'}});
  });

  it('checks bytes on equal length and timestamps and protects a curator edit', async () => {
    await materialize(src, dest, allowed);
    const original = await fs.stat(src);
    await fs.writeFile(src, 'other');
    await fs.utimes(src, original.atime, original.mtime);
    await expect(materialize(src, dest, allowed)).rejects.toMatchObject(conflict);
    await fs.writeFile(dest, 'local');
    await expect(materialize(src, dest, {...allowed,refresh:true})).rejects.toMatchObject(conflict);
    expect(await fs.readFile(dest,'utf8')).toBe('local');
  });

  it('holds equal historical files, aliased files, and mismatched asset membership', async () => {
    await fs.mkdir(path.dirname(dest));
    await fs.writeFile(dest, 'first');
    await expect(materialize(src, dest, allowed)).rejects.toMatchObject(conflict);
    await fs.unlink(dest);
    await fs.link(src, dest);
    await expect(materialize(src, dest, {...allowed, refresh:true})).rejects.toMatchObject(conflict);
    await expect(moveWorkingFile(dest, path.join(root,'keep.jpg'), 'keep')).rejects.toMatchObject(conflict);
    await fs.unlink(dest);
    await materialize(src, dest, allowed);
    await expect(materialize(src, dest, {...allowed, assetId:'different'})).rejects.toMatchObject(conflict);
  });

  it('serializes creators and tracks a move without replacing an occupied decision', async () => {
    const records = await Promise.all(Array.from({length:6}, () => materialize(src, dest, allowed)));
    expect(new Set(records.map(x => x.operationId)).size).toBe(1);
    expect(records.filter(x => x.outcome === 'reused')).toHaveLength(5);
    const target = path.join(root,'keep.jpg');
    await fs.writeFile(target,'local');
    await expect(moveWorkingFile(dest, target, 'keep')).rejects.toMatchObject(conflict);
    expect(await fs.readFile(target,'utf8')).toBe('local');
    await fs.unlink(target);
    const moved = await moveWorkingFile(dest, target, 'keep');
    expect(moved.outcome).toBe('moved');
    expect(moved.source).toEqual(moved.destination);
    expect(await moveWorkingFile(dest, target, 'keep')).toMatchObject({outcome:'reused',creationOutcome:'moved',operationId:moved.operationId});
    if (readAssetTag(target)) expect(moved.assetId).toBe(allowed.assetId);
  });

  it('holds a path replaced between exclusive publication and journal commit', async () => {
    const child = `
      import fs from 'node:fs/promises';
      import {syncBuiltinESMExports} from 'node:module';
      const [src,dest,module,options] = process.argv.slice(1);
      const lstat = fs.lstat.bind(fs);
      let replaced = false;
      fs.lstat = async (file,...args) => {
        const st = await lstat(file,...args);
        if (!replaced && file === dest) {
          replaced = true;
          await fs.rename(dest,dest+'.original');
          await fs.writeFile(dest,'external');
          return lstat(file,...args);
        }
        return st;
      };
      syncBuiltinESMExports();
      const {materialize} = await import(module);
      try { await materialize(src,dest,JSON.parse(options)); }
      catch (error) { if (error.code === 'ERENDITIONCONFLICT') process.exit(73); throw error; }
    `;
    const result = spawnSync(process.execPath,['--input-type=module','-e',child,src,dest,
      new URL('../src/storage/materialize.js',import.meta.url).href,JSON.stringify(allowed)],{encoding:'utf8',timeout:15000});
    expect(result.status,result.stderr).toBe(73);
    expect(await fs.readFile(dest,'utf8')).toBe('external');
    expect(await fs.readFile(dest+'.original','utf8')).toBe('first');
    expect(JSON.parse(await fs.readFile(journal))).toMatchObject({current:null,lastAttempt:{outcome:'unknown'}});
  });
  it('recovers an atomic refresh after the writer exits with the shard lock held', async () => {
    const first = await materialize(src, dest, allowed);
    await fs.writeFile(src, 'later');
    // Stop a child after exchange and before the completed journal replaces the intent.
    const child = `
      import fs from 'node:fs/promises';
      import {syncBuiltinESMExports} from 'node:module';
      const [source,destination,journal,module,options] = process.argv.slice(1);
      const rename = fs.rename.bind(fs);
      fs.rename = async (a,b) => {
        if (b === journal && !JSON.parse(await fs.readFile(a)).pending) process.exit(73);
        return rename(a,b);
      };
      syncBuiltinESMExports();
      const {materialize} = await import(module);
      await materialize(source,destination,{...JSON.parse(options),refresh:true});
    `;
    const result = spawnSync(process.execPath, ['--input-type=module','-e',child,src,dest,journal,
      new URL('../src/storage/materialize.js',import.meta.url).href, JSON.stringify(allowed)], {encoding:'utf8',timeout:15000});
    expect(result.status, result.stderr).toBe(73);
    const interrupted = JSON.parse(await fs.readFile(journal));
    expect(interrupted.pending.previous.operationId).toBe(first.operationId);
    await expect(materialize(src,dest,allowed)).resolves.toMatchObject({outcome:'reused',operationId:interrupted.pending.next.operationId});
    expect(await fs.readFile(dest,'utf8')).toBe('later');
    expect(await fs.readFile(journal+'.previous-'+interrupted.pending.next.operationId,'utf8')).toBe('first');
  });
  it('replays both sides of interrupted publication and keeps the displaced edition', async () => {
    const first = await materialize(src, dest, allowed);
    await fs.writeFile(src, 'later');
    const second = await materialize(src, dest, {...allowed,refresh:true});
    const backup = journal + '.previous-' + second.operationId;
    expect(await fs.readFile(backup,'utf8')).toBe('first');
    const state = JSON.parse(await fs.readFile(journal));
    state.current = first;
    state.pending = {kind:'materialize', next:second, previous:first};
    await fs.rename(backup,stage);
    await fs.writeFile(journal,JSON.stringify(state));
    expect(await materialize(src,dest,allowed)).toMatchObject({outcome:'reused',operationId:second.operationId});
    expect(await fs.readFile(backup,'utf8')).toBe('first');
    await fs.rename(dest,stage);
    await fs.rename(backup,dest);
    await fs.writeFile(journal,JSON.stringify(state));
    await expect(materialize(src,dest,allowed)).rejects.toMatchObject(conflict);
    expect(await fs.readFile(dest,'utf8')).toBe('first');
    expect(JSON.parse(await fs.readFile(journal)).current.operationId).toBe(first.operationId);
  });
});
