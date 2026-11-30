// RFC 0015. Both independently installed apps ship this storage protocol.
import { constants as F, createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { strictClone, unsupported, lock, exchange, publishNew, renameExclusive,
  readAssetTag, writeAssetTag } from './native.js';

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
const hashes = new Map();
async function inspect(file) {
  const h = await fs.open(file, F.O_RDONLY | (F.O_NOFOLLOW || 0));
  try {
    const st = await h.stat({bigint: true});
    if (!st.isFile()) throw held('Expected a regular file: ' + file);
    const key = stamp(st);
    let sha256 = hashes.get(key);
    if (!sha256) {
      const hash = createHash('sha256');
      for await (const chunk of h.createReadStream({autoClose: false})) hash.update(chunk);
      sha256 = hash.digest('hex');
    }
    if (key !== stamp(await statFile(file))) throw held('File changed during verification: ' + file);
    if (hashes.size >= 1024) hashes.delete(hashes.keys().next().value);
    hashes.set(key, sha256);
    return {id: objectId(st), stamp: key, sha256, logicalBytes: Number(st.size), links: Number(st.nlink),
      mode: Number(st.mode & 0o777n), mtime: st.mtime, atime: st.atime};
  } finally { await h.close(); }
}

async function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const h = await fs.open(dir, 'r');
  try { await h.sync(); } finally { await h.close(); }
}

async function writeState(file, state) {
  // One writer holds the shard lock. An interrupted temp is safe to overwrite.
  const temp = file + '.tmp';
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
    const state = await optional(async () => JSON.parse(await fs.readFile(file, 'utf8'))) ||
      {schema: 1, name, current: null};
    if (state.schema !== 1 || state.name !== name) throw held('Unrecognized receipt: ' + dest);
    const record = {file, state, stage: path.join(store, key + '.stage'), dest};
    try {
      await reconcile(record);
      const result = await fn(record);
      if (result.outcome === 'reused' && (state.lastAttempt?.outcome !== 'reused' ||
          state.lastAttempt?.requested !== result.requested || state.lastAttempt.operationId !== result.operationId)) {
        state.lastAttempt = {outcome:'reused', requested:result.requested, operationId:result.operationId, at:result.reusedAt};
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
    await fs.utimes(stage, source.atime, source.mtime);
    return {outcome: 'copied', primitive: 'read/write', reason: err.code};
  }
}

export async function materialize(srcPath, destPath, options = {}) {
  const src = path.resolve(srcPath), dest = path.resolve(destPath);
  if (src === dest) throw held('Source and destination are the same file');
  const role = options.role || 'editable-copy', policy = copyPolicy(options.policy);
  return withRecord(dest, {requested:policy, sourcePath:src, role}, async record => {
    const {file, state, stage} = record;
    const source = await inspect(src);
    const rendition = renditionOf(src, source, options);
    const existing = await optional(() => inspect(dest));
    const prior = state.current;
    if (existing) {
      if (existing.links !== 1 || sameId(existing.id, source.id) ||
          !prior || !sameId(prior.destination, existing.id) || prior.role !== role || prior.assetId !== rendition.assetId ||
          prior.sha256 !== existing.sha256) throw held('Edited, aliased or unverified destination: ' + dest);
      const sameResource = prior.resource === rendition.resource;
      if (!sameResource && !(options.refresh && rendition.assetId)) {
        throw held('Changing the selected resource requires a verified asset and explicit refresh: ' + dest);
      }
      if (sameResource && source.sha256 === existing.sha256 && (policy !== 'require-clone' || prior.outcome === 'cloned')) {
        return {...prior, creationOutcome: prior.outcome, outcome: 'reused', requested: policy,
          reusedAt: new Date().toISOString()};
      }
      if (!options.refresh) throw held('A different rendition or copy policy requires explicit refresh: ' + dest);
    }
    await fs.rm(stage, {force:true}); // private unpublished stage from before an intent
    try {
      const transfer = await makeStage(src, stage, source, policy, options.clone || strictClone);
      if (rendition.assetId) writeAssetTag(stage, rendition);
      const staged = await inspect(stage);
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
      return {...completed, refreshed: Boolean(existing)};
    } finally {
      // An intent may have committed its file before a subsequent error. Replay
      // resolves it under the lock before we touch either user-visible file.
      if (!state.pending) await fs.rm(stage, {force:true});
    }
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
