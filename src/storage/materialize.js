// RFC 0015. Both independently installed apps ship this storage protocol.
import { archiveVersion, proofKey } from './archiveProof.js';
import { constants as F, createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { strictClone, unsupported, lock, exchange, publishNew, renameExclusive,
  readAssetTag, writeAssetTag, cloneForHistoricalRead, cloneAllocation, deepReceipt } from './native.js';

export function copyPolicy(value = process.env.PHOTO_COPY_POLICY ||
    (process.platform === 'darwin' ? 'require-clone' : 'allow-copy')) {
  if (!['require-clone', 'allow-copy'].includes(value)) throw new Error('Invalid PHOTO_COPY_POLICY: ' + value);
  return value;
}

function held(detail) {
  return Object.assign(new Error(detail), {code: 'ERENDITIONCONFLICT'});
}

async function optional(fn) {
  try { return await fn(); }
  catch (err) { if (err.code !== 'ENOENT') throw err; return null; }
}

function objectId(st) { return {dev: String(st.dev), ino: String(st.ino)}; }
function sameId(a, b) { return !!a && !!b && a.dev === b.dev && a.ino === b.ino; }
function stamp(st) { return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':'); }
const statFile = file => fs.lstat(file, {bigint: true});

// ctime is kernel-maintained. The cache only avoids rereading an identical,
// previously hashed file generation in this process.
async function hashHandle(handle) {
  const hash = createHash('sha256');
  for await (const chunk of handle.createReadStream({autoClose:false, highWaterMark:1024 * 1024})) hash.update(chunk);
  return hash.digest('hex');
}

// A private, explicitly selected directory allows a historical audit to read
// every byte without moving the keeper's access date. Pin both file descriptors.
async function historicalHash(source, sourceStat, scratch) {
  const directory = await fs.open(scratch, F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW);
  const name = 'photo-select-hash-' + randomUUID();
  const shadow = path.join(scratch, name);
  try {
    const d = await directory.stat({bigint:true});
    if (!d.isDirectory() || d.dev !== sourceStat.dev || d.uid !== BigInt(process.getuid()) ||
        (d.mode & 0o077n) !== 0n || await fs.realpath(scratch) !== scratch) {
      throw held('Historical hash directory needs a private directory on the source volume');
    }
    cloneForHistoricalRead(source.fd, directory.fd, name);
    try {
      const copy = await fs.open(shadow, F.O_RDONLY | F.O_NOFOLLOW);
      try {
        const st = await copy.stat({bigint:true});
        const original = cloneAllocation(source.fd), cloned = cloneAllocation(copy.fd);
        if (!st.isFile() || st.dev !== sourceStat.dev || st.ino === sourceStat.ino || st.size !== sourceStat.size ||
            original.cloneId !== cloned.cloneId || cloned.privateBytes !== 0n) throw held('Historical read clone differs');
        return await hashHandle(copy);
      } finally { await copy.close(); }
    } finally { await fs.unlink(shadow); }
  } finally { await directory.close(); }
}

const hashes = new Map();
async function inspect(file, withAllocation = false, {proofs,expected,publishedStage,fresh=false}={}) {
  const h = await fs.open(file, F.O_RDONLY | (F.O_NOFOLLOW || 0));
  try {
    const st = await h.stat({bigint: true});
    if (!st.isFile()) throw held('Expected a regular file: ' + file);
    const key = stamp(st);
    const version = proofs && archiveVersion(h.fd, st);
    const hit = Boolean(version && expected && proofs.has(proofKey(version,st.ctimeNs,expected)));
    // An exclusive publication can change ctime. Only transfer the hash
    // from the just-read stage if the same object and generation survived.
    const published = version && version === publishedStage?.version;
    let sha256;
    if (hit) sha256 = expected;
    else if (published) sha256 = publishedStage.sha256;
    else if (!proofs && !fresh) sha256 = hashes.get(key);
    if (!sha256) {
      const scratch = process.env.PHOTO_SELECT_HISTORICAL_HASH_SCRATCH;
      sha256 = scratch ? await historicalHash(h, st, scratch) : await hashHandle(h);
    }
    if (version && version !== archiveVersion(h.fd,await h.stat({bigint:true})))
      throw held('Archive generation changed during verification');
    if (key !== stamp(await statFile(file))) throw held('File changed during verification: ' + file);
    if (hashes.size >= 1024) hashes.delete(hashes.keys().next().value);
    if (version) proofs.remember(proofKey(version,st.ctimeNs,sha256));
    if (!hit && !published) hashes.set(key, sha256);
    return {hit, version, id: objectId(st), stamp: key, sha256, allocation: withAllocation ? cloneAllocation(h.fd) : null, logicalBytes: Number(st.size), links: Number(st.nlink),
      mode: Number(st.mode & 0o777n), mtimeNs: st.mtimeNs, atimeNs: st.atimeNs};
  } finally { await h.close(); }
}

async function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const h = await fs.open(dir, 'r');
  try { await h.sync(); } finally { await h.close(); }
}

// Integration inventories use the same generation-pinned full reads as storage receipts.
export async function photoFileSha256(file) {
  return (await inspect(file)).sha256;
}

async function writeState(file, state) {
  // One writer holds the shard lock. An interrupted temp is safe to overwrite.
  const temp = file + '.tmp';
  if (process.platform === 'darwin' && Buffer.byteLength(temp) >= 1024) {
    return deepReceipt(file, JSON.stringify(state) + '\n');
  }
  const h = await fs.open(temp, 'w', 0o600);
  try { await h.writeFile(JSON.stringify(state) + '\n'); await h.sync(); }
  finally { await h.close(); }
  await fs.rename(temp, file);
  await syncDirectory(path.dirname(file));
}

async function withRecord(dest, request, fn) {
  const dir = path.dirname(dest);
  const name = path.basename(dest);
  const key = createHash('sha256').update(name).digest('hex');
  const store = path.join(dir, '.photo-materialization', key.slice(0, 2));
  await fs.mkdir(store, {recursive: true, mode: 0o700});
  const h = await fs.open(path.join(store, 'lock'), 'a+', 0o600);
  try {
    await lock(h);
    const file = path.join(store, key + '.json');
    const readRecord = () => process.platform === 'darwin' && Buffer.byteLength(file) >= 1024
      ? deepReceipt(file) : fs.readFile(file, 'utf8');
    const state = await optional(async () => JSON.parse(await readRecord())) ||
      {schema: 1, name, current: null};
    if (state.schema !== 1 || state.name !== name) throw held('Unrecognized receipt: ' + dest);
    const record = {file, state, stage: path.join(store, key + '.stage'), dest};
    try {
      await reconcile(record);
      const result = await fn(record);
      const inputChanged = result.verifiedInput && !sameId(state.lastAttempt?.verifiedInput, result.verifiedInput);
      if (result.outcome === 'reused' && (state.lastAttempt?.outcome !== 'reused' ||
          state.lastAttempt?.requested !== result.requested || state.lastAttempt.operationId !== result.operationId || inputChanged)) {
        state.lastAttempt = {outcome:'reused', requested:result.requested, operationId:result.operationId, at:result.reusedAt};
        if (result.verifiedInput) state.lastAttempt.verifiedInput = result.verifiedInput;
        await writeState(file, state);
      }
      return result;
    } catch (error) {
      if (!state.pending) {
        state.lastAttempt = {...request, outcome:error.code === 'ERENDITIONCONFLICT' ? 'unknown' : 'failed',
          code:error.code || 'EIO', at:new Date().toISOString()};
        await writeState(file, state);
      }
      throw error;
    }
  } finally { await h.close(); }
}

async function fileId(file) {
  const st = await optional(() => statFile(file));
  return st && objectId(st);
}

async function reconcile({file, state, stage, dest}) {
  const intent = state.pending;
  if (!intent) return;
  const published = sameId(await fileId(dest), intent.next.destination);
  if (published) {
    if (intent.previous && await fileId(stage)) {
      // Atomic exchange left the displaced file here. Keep its bytes, even
      // if an editor ignoring our advisory lock replaced it at the last moment.
      const displaced = await inspect(stage);
      if (!sameId(intent.previous.destination, displaced.id) || displaced.sha256 !== intent.previous.sha256) {
        // Both paths may have been edited by another program during recovery.
        // Retain the displaced object across rollback, including its latest bytes.
        await exchange(stage, dest);
        await renameExclusive(stage, file + '.conflict-' + intent.next.operationId);
        delete state.pending;
        await writeState(file, state);
        throw held('Concurrent destination edit preserved: ' + dest);
      }
      await renameExclusive(stage, file + '.previous-' + intent.next.operationId);
    } else if (intent.kind !== 'move' && sameId(await fileId(stage), intent.next.destination)) {
      await fs.unlink(stage); // portable exclusive publish interrupted after link
    }
    state.current = intent.next;
    delete state.lastAttempt;
  } else if (intent.kind !== 'move') {
    const staged = await fileId(stage);
    if (staged && !sameId(staged, intent.next.destination)) throw held('Interrupted operation requires inspection: ' + dest);
    if (staged) await fs.unlink(stage);
  }
  await syncDirectory(path.dirname(dest));
  delete state.pending;
  await writeState(file, state);
}

function renditionOf(src, source, options) {
  const inherited = readAssetTag(src);
  if (options.assetId && inherited?.assetId && options.assetId !== inherited.assetId) throw held('Asset identity conflicts with source tag: ' + src);
  return {
    assetId: options.assetId || inherited?.assetId || null,
    resource: options.resource || inherited?.resource || path.basename(src),
    sha256: source.sha256,
  };
}

async function makeStage(src, stage, source, policy, clone) {
  try { return {outcome: 'cloned', primitive: await clone(src, stage), reason: null}; }
  catch (err) {
    if (!unsupported.has(err.code) || policy !== 'allow-copy') throw err;
    // Some FORCE implementations leave the exclusively owned stage on failure.
    await fs.rm(stage, {force:true});
    await pipeline(createReadStream(src), createWriteStream(stage, {flags:'wx', mode:source.mode}));
    await fs.chmod(stage, source.mode);
    // Numeric strings preserve fractional seconds and support dates before the Unix epoch.
    await fs.utimes(stage, String(Number(source.atimeNs) / 1e9), String(Number(source.mtimeNs) / 1e9));
    return {outcome: 'copied', primitive: 'read/write', reason: err.code};
  }
}

export async function materialize(srcPath, destPath, options = {}) {
  const src = path.resolve(srcPath), dest = path.resolve(destPath);
  if (src === dest) throw held('Source and destination are the same file');
  const role = options.role || 'editable-copy', policy = copyPolicy(options.policy);
  return withRecord(dest, {requested:policy, sourcePath:src, role}, async record => {
    const {file, state, stage} = record;
    const prior = state.current;
    const proofs = role==='level-archive' && !options.refresh && !options.clone &&
      (!prior || (prior.primitive==='clonefile' && prior.sourcePath===src &&
      prior.outcome==='cloned' && prior.role===role)) ? options.proofs : undefined;
    const evidence = {proofs,expected:prior?.sha256,fresh:role==='level-archive' && process.env.PHOTO_SELECT_FULL_VERIFY==='1'};
    const source = await inspect(src,false,evidence);
    if (role==='level-archive' && source.links!==1) throw held('Aliased working file: '+src);
    const rendition = renditionOf(src, source, options);
    const existing = await optional(() => inspect(dest,false,evidence));
    if (existing) {
      if (prior?.primitive === 'verified-frozen-library-clone') {
        const tag = readAssetTag(src);
        if (role !== 'level-archive' || prior.role !== role || prior.workingPath !== src ||
            existing.links !== 1 || source.links !== 1 || sameId(source.id, existing.id) ||
            !sameId(prior.destination, existing.id) || prior.outcome !== 'cloned' ||
            source.sha256 !== prior.sha256 || existing.sha256 !== prior.sha256 ||
            (tag && (tag.assetId !== prior.library.assetId || tag.resource !== prior.library.resource ||
                     tag.sha256 !== prior.sha256))) throw held('Returning archive input differs from the frozen selection');
        return {...prior, outcome:'reused', creationOutcome:'cloned', requested:policy,
          reusedAt:new Date().toISOString()};
      }
      const registeredArchive = prior?.primitive === 'verified-library-archive-clone';
      if (registeredArchive && (src !== prior.sourcePath || source.links !== 1)) {
        throw held('Historical archive needs its registered working path and one independent file: ' + src);
      }
      if (existing.links !== 1 || sameId(existing.id, source.id) ||
          !prior || !sameId(prior.destination, existing.id) || prior.role !== role || prior.assetId !== rendition.assetId ||
          prior.sha256 !== existing.sha256) throw held('Edited, aliased or unverified destination: ' + dest);
      const sameResource = prior.resource === rendition.resource;
      if (!sameResource && !(options.refresh && rendition.assetId)) {
        throw held('Changing the selected resource requires a verified asset and explicit refresh: ' + dest);
      }
      if (sameResource && source.sha256 === existing.sha256 && (policy !== 'require-clone' || prior.outcome === 'cloned')) {
        if (registeredArchive && (source.stamp !== stamp(await statFile(src)) || existing.stamp !== stamp(await statFile(dest)))) {
          throw held('Historical archive or its working input changed during reuse: ' + dest);
        }
        if (source.hit || existing.hit) options.onVerified?.({
          sha256:prior.sha256, source:source.stamp, archive:existing.stamp, both:source.hit && existing.hit,
        });
        return {...prior, creationOutcome: prior.outcome, outcome: 'reused', requested: policy,
          reusedAt: new Date().toISOString(), ...(registeredArchive ? {verifiedInput:source.id} : {})};
      }
      if (!options.refresh) throw held('A different rendition or copy policy requires explicit refresh: ' + dest);
    }
    await fs.rm(stage, {force:true}); // private unpublished stage from before an intent
    try {
      const transfer = await makeStage(src, stage, source, policy, options.clone || strictClone);
      if (rendition.assetId) writeAssetTag(stage, rendition);
      const staged = await inspect(stage,false,{proofs});
      if (sameId(source.id, staged.id) || staged.links !== 1 || staged.sha256 !== source.sha256 ||
          stamp(await statFile(src)) !== source.stamp) throw held('Source or staged version changed: ' + src);
      const completed = {schema: 1, operationId: randomUUID(), recordedAt: new Date().toISOString(), role,
        requested: policy, sourcePath: src, source: source.id, destination: staged.id, logicalBytes: source.logicalBytes,
        ...rendition, ...transfer};
      const data = await fs.open(stage, 'r');
      try { await data.sync(); } finally { await data.close(); }
      state.pending = {kind: 'materialize', next: completed, previous: existing ? prior : null};
      await writeState(file, state);
      if (existing) {
        if (existing.stamp !== stamp(await statFile(dest))) throw held('Destination changed before refresh: ' + dest);
        await exchange(stage, dest);
      } else {
        await publishNew(stage, dest);
      }
      await reconcile(record);
      if (state.current?.operationId !== completed.operationId) throw held('Published destination was replaced before commit: ' + dest);
      if (staged.version && transfer.primitive==='clonefile') {
        const published = await inspect(dest,false,{proofs,publishedStage:staged});
        if (published.sha256!==staged.sha256 || !sameId(published.id,staged.id) || published.links!==1)
          throw held('Published archive changed during verification');
      }
      return {...completed, refreshed: Boolean(existing)};
    } finally {
      // An intent may have committed its file before a subsequent error. Replay
      // resolves it under the lock before we touch either user-visible file.
      if (!state.pending) await fs.rm(stage, {force:true});
    }
  });
}

// Explicit recovery of a historical level archive. The ordinary staging call
// still requires a valid receipt for every occupied destination.
export async function adoptHistoricalArchive(sourcePath, destPath, proof, resolveEdition, resolveStage) {
  const src = path.resolve(sourcePath), dest = path.resolve(destPath);
  const keeperPath = path.resolve(proof.keeperPath);
  const {displaced, assetId, resource, sha256} = proof;
  const frozen = proof.inputAbsent === true;
  if (!assetId || !resource || !/^[0-9a-f]{64}$/.test(sha256) ||
      path.isAbsolute(resource) || resource.split('/').some(part => !part || part === '.' || part === '..') ||
      !/^_level-[0-9]+$/.test(path.basename(path.dirname(dest))) || path.basename(src) !== path.basename(dest) ||
      !path.isAbsolute(displaced?.path || '') || !process.env.PHOTO_SELECT_HISTORICAL_HASH_SCRATCH ||
      typeof resolveEdition !== 'function') {
    throw held('Historical archive proof lacks an indexed edition, retained original, or hash directory');
  }
  const edition = await resolveEdition(assetId, resource);
  if (edition?.assetId !== assetId || edition.resource !== resource || edition.path !== keeperPath) {
    throw held('The archive keeper differs from its producer index');
  }
  let stage = null;
  if (frozen) {
    if (proof.inputId !== null || src !== path.join(path.dirname(path.dirname(dest)),path.basename(dest)) ||
        typeof resolveStage !== 'function') throw held('Missing historical input needs its completed stage record');
    stage = await resolveStage(src,dest);
    if (stage?.sourcePath !== src || stage.destinationPath !== dest ||
        !/^[0-9a-f]{64}$/.test(stage.manifestSha256) || !/^[0-9a-f]{64}$/.test(stage.stageSha256)) {
      throw held('Historical archive stage does not bind both paths');
    }
  }
  const request = {requested:'require-clone', sourcePath:src, role:'level-archive'};
  return withRecord(dest, request, async ({file, state}) => {
    const input = frozen ? await optional(() => inspect(src)) : await inspect(src);
    if (frozen && input) throw held('Working input has returned; verify the available file');
    const keeper = await inspect(keeperPath, true);
    const current = await inspect(dest, true);
    const inputEdition = input ? renditionOf(src, input, {}) : {assetId,resource,sha256};
    const tag = input ? readAssetTag(src) : null;
    const keeperTag = readAssetTag(keeperPath);
    const wrongTag = value => value && (value.assetId !== assetId || value.resource !== resource || value.sha256 !== sha256);
    if (wrongTag(tag) || wrongTag(keeperTag) ||
        (input && !sameId(input.id, proof.inputId)) || !sameId(keeper.id, proof.keeperId) ||
        !sameId(current.id, proof.destinationId) || sameId(current.id, input?.id) ||
        sameId(current.id, keeper.id) || !displaced.id || sameId(displaced.id, current.id) ||
        sameId(displaced.id, keeper.id) || sameId(displaced.id, input?.id) ||
        [input, keeper, current].some(v => v && (v.links !== 1 || v.sha256 !== sha256 || v.id.dev !== current.id.dev)) ||
        (frozen && stage.size !== current.logicalBytes) ||
        displaced.id.dev !== current.id.dev || current.allocation.privateBytes !== 0n ||
        current.allocation.cloneId !== keeper.allocation.cloneId) {
      throw held('Historical archive differs from its source or indexed keeper: ' + dest);
    }
    const prior = state.current;
    const primitive = frozen ? 'verified-frozen-library-clone' : 'verified-library-archive-clone';
    const sourceId = input?.id || keeper.id;
    if (prior) {
      if (prior.role !== request.role || prior.primitive !== primitive ||
          !sameId(prior.source, sourceId) || !sameId(prior.destination, current.id) ||
          !sameId(prior.displaced, displaced.id) || !sameId(prior.library?.id, keeper.id) ||
          prior.library.assetId !== assetId || prior.library.resource !== resource ||
          prior.sha256 !== sha256 || prior.assetId !== inputEdition.assetId ||
          prior.resource !== inputEdition.resource || (frozen && (prior.workingPath !== src ||
          prior.stage?.manifestSha256 !== stage.manifestSha256 || prior.stage?.stageSha256 !== stage.stageSha256))) {
        throw held('Historical archive already has a conflicting receipt');
      }
      return prior;
    }
    const old = await inspect(displaced.path);
    if (old.links !== 1 || !sameId(old.id, displaced.id) || old.sha256 !== sha256) {
      throw held('Retained archive file differs from the verified photo');
    }
    for (const [filePath, measure] of [[src,input],[keeperPath,keeper],[dest,current],[displaced.path,old]]) {
      const currentStat=await optional(() => statFile(filePath));
      if (measure ? !currentStat || stamp(currentStat) !== measure.stamp : currentStat) {
        throw held('Archive file changed during registration');
      }
    }
    const receipt = {schema:1, operationId:randomUUID(), recordedAt:new Date().toISOString(),
      ...request, ...inputEdition, sourcePath:frozen ? keeperPath : src, source:sourceId, destination:current.id, displaced:old.id,
      logicalBytes:current.logicalBytes, library:{id:keeper.id,assetId,resource}, outcome:'cloned',
      primitive, reason:null};
    if (frozen) Object.assign(receipt,{workingPath:src,stage:{manifestSha256:stage.manifestSha256,stageSha256:stage.stageSha256}});
    state.current = receipt;
    delete state.lastAttempt;
    await writeState(file, state);
    return receipt;
  });
}

// Read a completed historical round whose original working path is absent.
// Store a readback separately from an ordinary reuse with a returning input.
export async function verifyFrozenArchive(destPath, resolveStage) {
  const dest = path.resolve(destPath);
  if (!process.env.PHOTO_SELECT_HISTORICAL_HASH_SCRATCH || typeof resolveStage !== 'function') {
    throw held('Frozen archive verification needs protected reads and its stage records');
  }
  return withRecord(dest,{role:'level-archive',requested:'require-clone'},async ({file,state}) => {
    const prior = state.current;
    if (prior?.primitive !== 'verified-frozen-library-clone' || prior.role !== 'level-archive' ||
        await optional(() => statFile(prior.workingPath))) throw held('Frozen archive or working input changed');
    const stage = await resolveStage(prior.workingPath,dest);
    const keeper = await inspect(prior.sourcePath,true), current = await inspect(dest,true);
    if (!sameId(keeper.id,prior.library.id) || !sameId(keeper.id,prior.source) || !sameId(current.id,prior.destination) ||
        keeper.links !== 1 || current.links !== 1 || current.sha256 !== prior.sha256 || keeper.sha256 !== prior.sha256 ||
        current.allocation.privateBytes !== 0n || current.allocation.cloneId !== keeper.allocation.cloneId ||
        stage?.sourcePath !== prior.workingPath || stage.destinationPath !== dest || stage.size !== current.logicalBytes ||
        stage.manifestSha256 !== prior.stage.manifestSha256 || stage.stageSha256 !== prior.stage.stageSha256) {
      throw held('Frozen archive readback differs from registered extent, edition or manifests');
    }
    if (state.lastAttempt?.outcome !== 'verified-frozen' || state.lastAttempt.operationId !== prior.operationId) {
      state.lastAttempt={outcome:'verified-frozen',requested:'require-clone',operationId:prior.operationId};
      await writeState(file,state);
    }
    return {...prior,outcome:'verified-frozen'};
  });
}

export async function moveWorkingFile(srcPath, destPath, role) {
  const src = path.resolve(srcPath), dest = path.resolve(destPath);
  return withRecord(dest, {requested:'move', sourcePath:src, role}, async record => {
    const {state, file} = record;
    const source = await optional(() => inspect(src));
    if (!source) {
      const prior = state.current;
      const existing = await optional(() => inspect(dest));
      if (prior?.outcome === 'moved' && prior.sourcePath === src && prior.role === role &&
          existing?.links === 1 && sameId(prior.destination, existing.id) && prior.sha256 === existing.sha256) {
        return {...prior, creationOutcome:'moved', outcome:'reused', reusedAt:new Date().toISOString()};
      }
      throw held('Cannot reconcile missing move source: ' + src);
    }
    if (source.links !== 1 || await fileId(dest)) throw held('Aliased working file or occupied decision path: ' + dest);
    const parent = await fs.stat(path.dirname(dest), {bigint:true});
    if (String(parent.dev) !== source.id.dev) throw Object.assign(new Error('Working-file move crossed a volume boundary'), {code:'EXDEV'});
    const next = {schema:1, operationId:randomUUID(), recordedAt:new Date().toISOString(), role,
      requested:'move', outcome:'moved', primitive:'exclusive-rename', reason:null,
      sourcePath:src, source:source.id, destination:source.id, logicalBytes:source.logicalBytes,
      ...renditionOf(src, source, {})};
    state.pending = {kind:'move', next};
    await writeState(file, state);
    if (stamp(await statFile(src)) !== source.stamp) throw held('Working file changed before move: ' + src);
    await renameExclusive(src, dest);
    await syncDirectory(path.dirname(src));
    await reconcile(record);
    if (state.current?.operationId !== next.operationId) throw held('Decision path was replaced before commit: ' + dest);
    return next;
  });
}


// No writes to the selection. With no cache, force two fresh byte reads.
export async function verifyArchiveBytes(src,dest,{sha256,source,archive},proofs) {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw held('Missing archive digest');
  const evidence={proofs,expected:sha256,fresh:true};
  const a=await inspect(src,false,evidence);
  const b=await inspect(dest,false,evidence);
  if (a.links!==1 || b.links!==1 || sameId(a.id,b.id) ||
      a.sha256!==sha256 || b.sha256!==sha256 || (source && a.stamp!==source) ||
      (archive && b.stamp!==archive) || a.stamp!==stamp(await statFile(src)))
    throw held('Archive pair no longer matches');
  return a.hit && b.hit;
}
