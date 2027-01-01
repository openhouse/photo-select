import fs from 'node:fs';
import path from 'node:path';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { check, digest } from '../core/anthropic.js';
import { roles } from '../core/pairedPlan.js';
import { save } from '../study/store.js';
import { lock } from '../storage/native.js';

export async function exclusive(file, run) {
  const h = await open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    check(await lock(h, { wait: false }), 'Active writer. Wait for a closed level.');
    return await run();
  } finally {
    await h.close();
  }
}

export function folder(root, name) {
  const dest = path.join(root, name);
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { mode: 0o700 });
  const stat = fs.lstatSync(dest);
  check(
    stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    'Unsafe paired directory.'
  );
  return dest;
}

function privateFile(file) {
  const st = fs.lstatSync(file);
  check(
    st.isFile() && st.nlink === 1 && st.uid === process.getuid() && !(st.mode & 0o077),
    'Unsafe paired record.'
  );
  return st;
}

export function readSafe(file) {
  privateFile(file);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Immutable once published, including a replay after death between rename and acknowledgement.
export function put(file, value) {
  if (!fs.existsSync(file)) save(file, value);
  else check(digest(readSafe(file)) === digest(value), 'Conflicting paired record.');
}

function debt(r) {
  if (!r || r.adopted) return { micros: 0, requests: 0 };
  const micros = r.attempts.reduce((sum, a) => sum + (a.micros ?? r.reserve), r.reserve * r.left);
  const requests = r.attempts.length + r.left;
  check(
    Number.isSafeInteger(micros) && micros >= 0 && Number.isSafeInteger(requests) && requests >= 0,
    'Invalid outstanding reservation.'
  );
  return { micros, requests };
}

// The coordinator is the sole writer. No await occurs between checking the
// shared budget and syncing the reservation for every missing role.
export class Journal {
  rows = new Map();
  used = { luna: { micros: 0, requests: 0 }, meta: { micros: 0, requests: 0 } };
  static async open(root, plan, create = false) {
    const j = new Journal();
    j.file = path.join(root, 'events.ndjson');
    j.tip = path.join(root, 'tip.json');
    j.hash = plan;
    j.bytes = 0;
    if (create) {
      fs.writeFileSync(j.file, '', { flag: 'wx', mode: 0o600, flush: true });
      save(j.tip, { hash: plan, bytes: 0 });
      return j;
    }
    const prior = readSafe(j.tip);
    const size = privateFile(j.file).size;
    check(size >= prior.bytes, 'Truncated paired journal.');
    const lines = createInterface({
      input: fs.createReadStream(j.file, { end: Math.max(size - 1, 0) }),
      crlfDelay: Infinity,
    });
    let anchored = prior.bytes === 0 && prior.hash === plan;
    for await (const line of lines) {
      const [key, row, hash] = JSON.parse(line);
      check(hash === digest([j.hash, key, row]), 'Damaged paired journal.');
      j.bytes += Buffer.byteLength(line) + 1;
      j.apply(key, row, hash);
      if (j.bytes === prior.bytes) anchored = prior.hash === hash;
    }
    check(anchored && j.bytes === size, 'Incomplete or substituted journal. Reconcile locally.');
    return j;
  }
  get(key) {
    return this.rows.get(key);
  }
  apply(key, row, hash) {
    const old = this.get(key);
    for (const r of roles) {
      const prev = debt(old?.[r]),
        next = debt(row[r]);
      for (const field of ['micros', 'requests']) this.used[r][field] += next[field] - prev[field];
    }
    this.rows.set(key, row);
    this.hash = hash;
  }
  set(key, row) {
    check(!this.broken, 'Journal stopped.');
    this.broken = true;
    const hash = digest([this.hash, key, row]);
    const event = JSON.stringify([key, row, hash]) + '\n';
    check(privateFile(this.file).size === this.bytes, 'Journal changed.');
    fs.appendFileSync(this.file, event, { flush: true });
    this.bytes += Buffer.byteLength(event);
    save(this.tip, { hash, bytes: this.bytes });
    this.apply(key, row, hash);
    this.broken = false;
  }
}
