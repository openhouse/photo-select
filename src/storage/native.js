// The OS operations in this module must either perform the requested operation
// or return its real error. In particular, a best-effort copy cannot earn a clone receipt.
import koffi from 'koffi';
import { constants, fsync, readFile, writeFile } from 'node:fs';
import { copyFile, link, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { getSystemErrorName, promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const darwin = process.platform === 'darwin';
const windows = process.platform === 'win32';
const libc = windows ? null : koffi.load(null);
const clonefile = darwin && libc.func('int clonefile(const char *, const char *, unsigned int)');
const cloneHandleAt = darwin && libc.func('int fclonefileat(int, int, const char *, unsigned int)');
const renamex = darwin && libc.func('int renamex_np(const char *, const char *, unsigned int)');
const openAt = darwin && libc.func('int openat(int, const char *, int, ...)');
const renameAt = darwin && libc.func('int renameat(int, const char *, int, const char *)');
const closeFd = darwin && libc.func('int close(int)');
const flock = !windows && libc.func('int flock(int, int)');
let renameat2;
if (process.platform === 'linux') {
  try { renameat2 = libc.func('int renameat2(int, const char *, int, const char *, unsigned int)'); }
  catch { /* Older libc has no renameat2. */ }
}

function check(result, operation) {
  if (result === 0) return;
  const errno = koffi.errno();
  const code = getSystemErrorName(-errno);
  throw Object.assign(new Error(operation + ' failed: ' + code), {code, errno});
}

export const unsupported = new Set(['EXDEV', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'ENOTTY', 'ERR_FS_COPYFILE_IMPL']);

export function cloneForHistoricalRead(sourceFd, directoryFd, name) {
  if (!darwin) throw Object.assign(new Error('Historical reads require native APFS clones'), {code:'ENOTSUP'});
  check(cloneHandleAt(sourceFd, directoryFd, name, 0), 'fclonefileat');
}

// The image path can fit Darwin's PATH_MAX while its longer receipt path cannot.
// Open by the leaf name under the same locked shard and preserve atomic publication.
export async function deepReceipt(file, contents) {
  const dir = await open(path.dirname(file), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const name = path.basename(file);
    const writing = contents !== undefined;
    const leaf = writing ? name + '.tmp' : name;
    const flags = writing ? constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC : constants.O_RDONLY;
    const darwinCloseOnExec = 0x01000000;
    const fd = openAt(dir.fd,leaf,flags | constants.O_NOFOLLOW | darwinCloseOnExec,'int',0o600);
    if (fd < 0) check(fd,'openat receipt');
    try {
      if (!writing) return await promisify(readFile)(fd,'utf8');
      await promisify(writeFile)(fd,contents);
      await promisify(fsync)(fd);
    } finally { check(closeFd(fd),'close receipt'); }
    check(renameAt(dir.fd,leaf,dir.fd,name),'renameat receipt');
    await dir.sync();
  } finally { await dir.close(); }
}

export async function strictClone(src, dest) {
  if (darwin) {
    check(clonefile(src, dest, 1), 'clonefile'); // CLONE_NOFOLLOW
    return 'clonefile';
  }
  if (process.platform !== 'linux') throw Object.assign(new Error('Clone-only primitive unavailable'), {code: 'ENOTSUP'});
  await copyFile(src, dest, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL);
  return 'COPYFILE_FICLONE_FORCE';
}

// The handle stays open for the transaction. Closing it, including on process
// death, releases the lock. Nonblocking attempts leave libuv's I/O pool free.
let win;
function windowsCalls() {
  if (!win) {
    const kernel = koffi.load('kernel32.dll');
    win = {
      handle: koffi.load('ucrtbase.dll').func('intptr_t _get_osfhandle(int)'),
      lock: kernel.func('int __stdcall LockFile(intptr_t, uint32_t, uint32_t, uint32_t, uint32_t)'),
      move: kernel.func('int __stdcall MoveFileW(str16, str16)'),
      lastError: kernel.func('uint32_t __stdcall GetLastError()'),
    };
  }
  return win;
}

export async function lock(handle, {wait=true}={}) {
  for (;;) {
    if (windows) {
      const api = windowsCalls();
      if (api.lock(api.handle(handle.fd), 0, 0, 1, 0)) return true;
      const error = api.lastError();
      if (error !== 33) throw new Error('LockFile failed: ' + error);
    } else {
      const result = flock(handle.fd, 2 | 4); // LOCK_EX | LOCK_NB
      if (result === 0) return true;
      const code = getSystemErrorName(-koffi.errno());
      if (!['EAGAIN', 'EWOULDBLOCK', 'EINTR'].includes(code)) {
        throw Object.assign(new Error('flock failed: ' + code), {code});
      }
    }
    if (!wait) return false;
    await delay(15);
  }
}

export async function renameExclusive(src, dest) {
  if (darwin) return check(renamex(src, dest, 4), 'renamex_np(EXCL)');
  if (renameat2) {
    const result = renameat2(-100, src, -100, dest, 1); // AT_FDCWD, RENAME_NOREPLACE
    if (result === 0) return;
    const code = getSystemErrorName(-koffi.errno());
    if (!['ENOSYS', 'EINVAL', 'EOPNOTSUPP'].includes(code)) throw Object.assign(new Error('renameat2: ' + code), {code});
  }
  if (windows) {
    const api = windowsCalls();
    if (api.move(src, dest)) return;
    const error = api.lastError();
    const code = {17: 'EXDEV', 80: 'EEXIST', 183: 'EEXIST'}[error] || 'EIO';
    throw Object.assign(new Error('MoveFileW failed: ' + error), {code});
  }
  // Only an atomic exclusive operation may publish an editable working file.
  // On older Unix this links the *independent staged inode* before releasing
  // its private name. Moves of user working files require true atomic rename.
  throw Object.assign(new Error('No exclusive rename on this platform'), {code: 'ENOTSUP'});
}

export async function publishNew(stage, dest) {
  try { await renameExclusive(stage, dest); }
  catch (error) {
    if (error.code !== 'ENOTSUP') throw error;
    await link(stage, dest);
    await unlink(stage);
  }
}

// Preserve the displaced version even if a second program edited or replaced
// it immediately before publication. The caller reconciles this stage on retry.
export async function exchange(stage, dest) {
  if (darwin) return check(renamex(stage, dest, 2), 'renamex_np(SWAP)');
  if (renameat2) return check(renameat2(-100, stage, -100, dest, 2), 'renameat2(EXCHANGE)');
  throw Object.assign(new Error('Atomic guarded refresh is unavailable'), {code: 'ENOTSUP'});
}


// Finder preserves this small rendition binding when it copies a tagged file.
// File identities, local paths and application receipts stay in the directory.
const attrName = darwin ? 'com.openhouse.photo-rendition' : 'user.openhouse.photo-rendition';
const attrOS = darwin || process.platform === 'linux';
const listAttr = darwin && libc.func('intptr_t listxattr(const char *, _Out_ void *, size_t, int)');
const getAttr = attrOS && libc.func(darwin
  ? 'intptr_t getxattr(const char *, const char *, void *, size_t, uint32_t, int)'
  : 'intptr_t getxattr(const char *, const char *, void *, size_t)');
const setAttr = attrOS && libc.func(darwin
  ? 'int setxattr(const char *, const char *, const void *, size_t, uint32_t, int)'
  : 'int setxattr(const char *, const char *, const void *, size_t, int)');

export function readAssetTag(file) {
  if (!getAttr) return null;
  const buf = Buffer.alloc(4096);
  const count = darwin ? getAttr(file, attrName, buf, buf.length, 0, 1) : getAttr(file, attrName, buf, buf.length);
  if (count < 0) {
    const errno = koffi.errno();
    if ((darwin && errno === 93) || (!darwin && errno === 61)) return null;
    const code = errno > 0 ? getSystemErrorName(-errno) : 'EIO';
    if (['ENOATTR', 'ENODATA', 'ENOTSUP', 'EOPNOTSUPP'].includes(code)) return null;
    // Some macOS reads have returned an unrecognized error number for an
    // untagged image. A successful listing can independently establish absence.
    if (darwin && (errno === 0 || code.startsWith('Unknown system error'))) {
      const names = Buffer.alloc(64 * 1024);
      const length = Number(listAttr(file, names, names.length, 1)); // XATTR_NOFOLLOW
      if (length >= 0 && !names.toString('utf8', 0, length).split('\0').includes(attrName)) return null;
    }
    throw Object.assign(new Error('Cannot read rendition tag: ' + code), {code});
  }
  return JSON.parse(buf.subarray(0, Number(count)).toString());
}

export function writeAssetTag(file, rendition) {
  if (!setAttr) return;
  const data = Buffer.from(JSON.stringify(rendition));
  if (data.length > 4096) throw new Error('Rendition tag exceeds 4096 bytes');
  const result = darwin ? setAttr(file, attrName, data, data.length, 0, 1) : setAttr(file, attrName, data, data.length, 0);
  if (result && unsupported.has(getSystemErrorName(-koffi.errno()))) return; // sidecar retains binding
  check(result, 'setxattr');
}

// Darwin sys/attr.h packs returned attributes on four-byte boundaries.
const fgetattrlist = darwin && libc.func('int fgetattrlist(int, const void *, _Out_ void *, size_t, unsigned long)');
export function cloneAllocation(fd) {
  if (!darwin) throw Object.assign(new Error('Historical adoption needs APFS allocation evidence'), {code:'ENOTSUP'});
  const request = Buffer.alloc(24);
  request.writeUInt16LE(5);                         // ATTR_BIT_MAP_COUNT
  request.writeUInt32LE(0x80000000, 4);             // ATTR_CMN_RETURNED_ATTRS
  const fields = 0x108;                             // ATTR_CMNEXT_PRIVATESIZE | ATTR_CMNEXT_CLONEID
  request.writeUInt32LE(fields, 20);
  const result = Buffer.alloc(40);
  check(fgetattrlist(fd, request, result, result.length, 0x20), 'fgetattrlist');
  if (result.readUInt32LE() !== result.length || (result.readUInt32LE(20) & fields) !== fields ||
      result.readBigInt64LE(24) < 0n || result.readBigUInt64LE(32) === 0n) {
    throw Object.assign(new Error('APFS did not return clone and private-byte evidence'), {code:'ENOTSUP'});
  }
  return {privateBytes:result.readBigInt64LE(24), cloneId:result.readBigUInt64LE(32)};
}
