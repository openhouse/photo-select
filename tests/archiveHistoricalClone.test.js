import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {expect, it, vi} from 'vitest';
import {ensureClone} from '../src/archive/ensureClone.js';
import {adoptHistoricalArchive,verifyFrozenArchive} from '../src/storage/materialize.js';
import {strictClone} from '../src/storage/native.js';

async function identity(file) {
  const st = await fs.lstat(file, {bigint:true});
  return {dev:String(st.dev), ino:String(st.ino)};
}

it.skipIf(process.platform !== 'darwin').each([926,944])('registers and reopens a deep archive with a %i-byte directory', async (length) => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'deep-receipt-')));
  let working = temp;
  const workingLength = length - '/_level-146'.length;
  while (Buffer.byteLength(working) + 12 < workingLength) working = path.join(working, '_keep');
  working = path.join(working, 'x'.repeat(workingLength - Buffer.byteLength(working) - 1));
  const dir = path.join(working, '_level-146');
  const input = path.join(working,'photo.jpg'), archive = path.join(dir,'photo.jpg');
  const keeper = path.join(temp,'keeper.jpg'), parked = path.join(temp,'old.jpg');
  const bytes = Buffer.alloc(128 * 1024, 17);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  vi.stubEnv('PHOTO_SELECT_HISTORICAL_HASH_SCRATCH',temp);
  vi.stubEnv('PHOTO_COPY_POLICY','require-clone');
  try {
    await fs.mkdir(dir,{recursive:true});
    for (const file of [keeper,input,parked]) await fs.writeFile(file,bytes);
    await strictClone(keeper,archive);
    const proof = {assetId:'deep',resource:'keeper.jpg',sha256,keeperPath:keeper,
      inputId:await identity(input),keeperId:await identity(keeper),destinationId:await identity(archive),
      displaced:{path:parked,id:await identity(parked)}};
    const lookup = async () => ({assetId:'deep',resource:'keeper.jpg',path:keeper});
    const first = await adoptHistoricalArchive(input,archive,proof,lookup);
    expect(await ensureClone(input,archive)).toBe('skipped');
    expect((await adoptHistoricalArchive(input,archive,proof,lookup)).operationId).toBe(first.operationId);
    const key = createHash('sha256').update('photo.jpg').digest('hex');
    const tail = path.join('.photo-materialization',key.slice(0,2),key+'.json');
    expect(Buffer.byteLength(path.join(dir,tail))+4).toBeGreaterThanOrEqual(1024);
    const shard = path.dirname(path.join(dir,tail));
    const record = JSON.parse(execFileSync('/bin/cat',[key+'.json'],{cwd:shard,encoding:'utf8'}));
    expect(record.current).toMatchObject({operationId:first.operationId,sourcePath:input,destination:proof.destinationId});
    expect(record.lastAttempt).toMatchObject({outcome:'reused',operationId:first.operationId});
  } finally {
    vi.unstubAllEnvs();
    // Clean up from the shard's short parent even on Darwin versions where
    // recursive removal constructs a full path to every receipt.
    if (await fs.stat(dir).catch(()=>null)) execFileSync('/bin/rm',['-rf','.photo-materialization'],{cwd:dir});
    await fs.rm(temp,{recursive:true,force:true});
  }
});

it.skipIf(process.platform !== 'darwin')('binds an untagged legacy archive to its actual input and indexed keeper', async () => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'level-storage-')));
  const input = path.join(temp, 'work', 'photo.jpg');
  const archive = path.join(temp, '_level-001', 'photo.jpg');
  const keeper = path.join(temp, 'render-A.jpg');
  const parked = path.join(temp, 'old.jpg');
  const bytes = Buffer.alloc(2 * 1024 * 1024, 37);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  vi.stubEnv('PHOTO_SELECT_HISTORICAL_HASH_SCRATCH', temp);
  vi.stubEnv('PHOTO_COPY_POLICY','require-clone');
  try {
    for (const dir of [path.dirname(input),path.dirname(archive)]) await fs.mkdir(dir);
    for (const file of [input,keeper,parked]) await fs.writeFile(file,bytes);
    await strictClone(keeper,archive);
    const proof = {assetId:'fixture-A',resource:'editions/render-A.jpg',sha256,keeperPath:keeper,
      inputId:await identity(input),keeperId:await identity(keeper),destinationId:await identity(archive),
      displaced:{path:parked,id:await identity(parked)}};
    const lookup = async () => ({assetId:proof.assetId,resource:proof.resource,path:keeper});
    const adopt = (p=proof, resolve=lookup) => adoptHistoricalArchive(input,archive,p,resolve);
    await expect(adopt({...proof,assetId:'fixture-B'})).rejects.toThrow(/index/);
    await expect(adopt({...proof,inputId:proof.destinationId})).rejects.toThrow(/differs/);
    const first = await adopt();
    expect(first).toMatchObject({role:'level-archive',assetId:null,resource:'photo.jpg',
      source:proof.inputId,library:{assetId:'fixture-A',resource:proof.resource,id:proof.keeperId}});
    expect(await ensureClone(input,archive)).toBe('skipped');
    await fs.unlink(parked);
    expect((await adopt()).operationId).toBe(first.operationId);
    const key = createHash('sha256').update(path.basename(archive)).digest('hex');
    const file = path.join(path.dirname(archive),'.photo-materialization',key.slice(0,2),key+'.json');
    const record = async () => JSON.parse(await fs.readFile(file,'utf8'));
    const creation = (await record()).current;
    // Simulate recovery upstream while keeping the historical input available as a witness.
    await fs.rename(input, parked);
    await strictClone(keeper,input);
    const successor = await identity(input);
    expect(successor).not.toEqual(creation.source);
    const other = path.join(temp,'photo.jpg');
    await strictClone(keeper,other);
    await expect(ensureClone(other,archive)).rejects.toThrow(/registered working path/);
    expect(await ensureClone(input,archive)).toBe('skipped');
    const reopened = await record();
    expect(reopened.current).toEqual(creation);
    expect(reopened.lastAttempt).toMatchObject({operationId:first.operationId,outcome:'reused',verifiedInput:successor});
    expect(await identity(archive)).toEqual(proof.destinationId);
    expect(await ensureClone(input,archive)).toBe('skipped');
    expect((await record()).lastAttempt).toEqual(reopened.lastAttempt);
    const f = await fs.open(archive,'r+');
    try { await f.write(Buffer.from([12]),0,1,0); } finally { await f.close(); }
    await expect(ensureClone(input,archive)).rejects.toThrow(/Edited/);
    for (const file of [keeper,input]) {
      expect(createHash('sha256').update(await fs.readFile(file)).digest('hex')).toBe(sha256);
    }
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(temp,{recursive:true,force:true});
  }
});

it.skipIf(process.platform !== 'darwin')('reopens a frozen selection and verifies a later returning working input', async () => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'frozen-storage-')));
  const working=path.join(temp,'photo.jpg'), stored=path.join(temp,'_level-002','photo.jpg');
  const keeper=path.join(temp,'render.jpg'), parked=path.join(temp,'retained.jpg');
  const bytes=Buffer.alloc(1024*1024,18), hash=value=>createHash('sha256').update(value).digest('hex');
  const sha256=hash(bytes);
  vi.stubEnv('PHOTO_SELECT_HISTORICAL_HASH_SCRATCH',temp);
  vi.stubEnv('PHOTO_COPY_POLICY','require-clone');
  try {
    await fs.mkdir(path.dirname(stored));
    for (const file of [keeper,parked]) await fs.writeFile(file,bytes);
    await strictClone(keeper,stored);
    const proof={inputAbsent:true,inputId:null,assetId:'fixture-F',resource:'index/F.jpg',sha256,
      keeperPath:keeper,keeperId:await identity(keeper),destinationId:await identity(stored),
      displaced:{path:parked,id:await identity(parked)}};
    const index=async()=>({assetId:proof.assetId,resource:proof.resource,path:keeper});
    const stage={sourcePath:working,destinationPath:stored,size:bytes.length,
      manifestSha256:hash('manifest'),stageSha256:hash('staged')};
    const lookup=async()=>stage;
    await expect(adoptHistoricalArchive(working,stored,proof,index,async()=>({...stage,size:1}))).rejects.toThrow(/differs/);
    const registered=await adoptHistoricalArchive(working,stored,proof,index,lookup);
    expect(registered).toMatchObject({workingPath:working,sourcePath:keeper,source:proof.keeperId,primitive:'verified-frozen-library-clone'});
    expect((await verifyFrozenArchive(stored,lookup)).outcome).toBe('verified-frozen');
    await expect(verifyFrozenArchive(stored,async()=>({...stage,stageSha256:hash('changed')}))).rejects.toThrow(/readback/);
    await fs.unlink(parked);
    expect((await adoptHistoricalArchive(working,stored,proof,index,lookup)).operationId).toBe(registered.operationId);
    await fs.writeFile(working,bytes);
    await expect(verifyFrozenArchive(stored,lookup)).rejects.toThrow(/working input changed/);
    expect(await ensureClone(working,stored)).toBe('skipped');
    await fs.writeFile(working,'an edited version');
    await expect(ensureClone(working,stored)).rejects.toThrow(/Returning archive input differs/);
    expect(hash(await fs.readFile(stored))).toBe(sha256);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(temp,{recursive:true,force:true});
  }
});
