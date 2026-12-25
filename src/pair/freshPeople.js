// RFC 0025. Freeze labels before calling the unmodified paired planner. Its
// fresh-source check forbids an ordinary selection pin in the photo folder.
import path from 'node:path';
import { constants, existsSync } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { SUPPORTED_EXTENSIONS } from '../config.js';
import { assertDistinct, hash, held } from '../core/peopleSnapshot.js';
import { ensurePeopleSnapshot } from '../peopleSnapshot.js';
import { labelPolicy, peoplePaths } from '../selectionPeople.js';
import { bounded } from './inputs.js';
import { handoff } from './plan.js';

export async function freshPeople({ dir, home, policyPath, signal, onProgress }) {
  signal?.throwIfAborted();
  const base = process.env.PHOTO_FILTER_API_BASE || 'http://localhost:3000';
  if (!URL.canParse(base)) throw held('Invalid Photo Filter origin.');
  const endpoint = new URL(base);
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.href !== endpoint.origin + '/'
  )
    throw held('Use a loopback Photo Filter origin for automatic people lookup.');

  const source = await realpath(dir);
  const st = await lstat(home);
  const root = await realpath(home);
  if (
    !st.isDirectory() ||
    st.uid !== process.getuid() ||
    st.mode & 0o077 ||
    root === source ||
    root.startsWith(source + path.sep) ||
    source.startsWith(root + path.sep)
  )
    throw held('Use a private paired project outside the photo folder.');
  for (let p = root; path.dirname(p) !== p; p = path.dirname(p))
    if (existsSync(path.join(p, '.git'))) throw held('Store paired evidence outside Git.');

  // handoff creates the ordinary writer lock. Its parent may be a symlink
  // or may not exist yet, so resolve before creating anything.
  const { dir: store } = await peoplePaths(source);
  let existing = store;
  while (!existsSync(existing)) existing = path.dirname(existing);
  const ancestor = await realpath(existing);
  if (ancestor === source || ancestor.startsWith(source + path.sep))
    throw held('Use people storage outside the photo folder.');

  return handoff({ dir, basis: 'fresh' }, async () => {
    const entries = await readdir(source, { withFileTypes: true });
    const prior =
      /^(?:_level-\d+|_keep|_aside|NEEDS_REVIEW|\.batch|\.photo-select-people-v1|\.photo-materialization|minutes-.*\.json)$/i;
    const ordinary = await readdir(store);
    if (entries.some((e) => prior.test(e.name)) || ordinary.some((f) => f !== 'selection.lock'))
      throw held('Prior selection evidence found. Check the original project before planning.');
    const files = entries
      .filter((e) => SUPPORTED_EXTENSIONS.includes(path.extname(e.name).toLowerCase()))
      .map((e) => e.name)
      .sort();
    if (!files.length) throw held('No photos found for paired selection.');
    assertDistinct(files);

    // Hash without rendering. The planner will independently check these
    // identities against the exact buffers it uses to render provider inputs.
    const identities = new Map();
    await bounded(
      files,
      4,
      signal,
      (progress) => onProgress?.({ stage: 'hashing', ...progress }),
      async (name) => {
        const file = await open(
          path.join(source, name),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
        );
        try {
          const before = await file.stat({ bigint: true });
          if (!before.isFile() || before.nlink !== 1n)
            throw held('Expected ordinary single-link photographs.');
          const identity = hash(await file.readFile({ signal }));
          if ((await file.stat({ bigint: true })).ctimeNs !== before.ctimeNs)
            throw held('Photo changed during people lookup.');
          identities.set(name, identity);
        } finally {
          await file.close();
        }
      }
    );
    const { policy } = await labelPolicy(policyPath);
    const snapshot = await ensurePeopleSnapshot({
      dir: path.join(root, 'people'),
      files,
      identify: (name) => identities.get(name),
      apiBase: endpoint.origin,
      maxRetries: 0,
      policy,
      signal,
      onProgress,
    });
    if (snapshot.count !== files.length) throw held('The paired people edition has a different membership.');
    return snapshot.path;
  });
}
