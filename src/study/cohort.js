import { expanded, edition } from './expanded.js';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, digest } from '../core/anthropic.js';
import { CURATORS } from '../core/knowledgeLive.js';
import { credentialLike } from '../core/githubBridge.js';
import { sanitizePeople } from '../lib/people.js';
import { finalizeCurators } from '../core/finalizeCurators.js';
import { buildPrompt, DEFAULT_PROMPT_PATH } from '../templates.js';
import { read, save, seal, open } from './store.js';

export const kit = fileURLToPath(new URL('../../evals/study_archive.py', import.meta.url));
const unique = (a) => a.length > 0 && new Set(a).size === a.length;
async function metadata(content) {
  const result = [];
  for (const b of content.filter((b) => b.type === 'input_image')) {
    const data = Buffer.from(b.image_url.split(',')[1], 'base64');
    const { width, height, orientation = 1, format } = await sharp(data).metadata();
    check(
      width && height && Math.max(width, height) <= 8000 && b.image_url.startsWith('data:image/' + format + ';'),
      'Image type or dimensions unsupported.',
    );
    result.push({ submitted: digest(data), width, height, orientation });
  }
  return result;
}
export async function packet(request, freeze = false) {
  const { images, curators, prompt, promptCachePrefix, photoPeople, fieldNotesDiff } = request;
  const { buildMessages } = await import('../chatClient.js');
  const { messages, used } = await buildMessages(prompt, images, curators, { photoPeople, isolated: freeze });
  const files = used.map((f) => path.basename(f));
  check(unique(files) && files.length === images.length, 'Image preparation lost a file.');
  const content = messages[1].content.map((b) =>
    b.type === 'text'
      ? { ...b, type: 'input_text' }
      : { type: 'input_image', image_url: b.image_url.url, detail: 'high' },
  );
  return {
    prefix: promptCachePrefix,
    prompt: messages[0].content,
    content,
    curators,
    files,
    photoPeople,
    phase: request.expectFieldNotesMd ? 'notes' : request.expectFieldNotesDiff ? 'diff' : 'triage',
    diff: fieldNotesDiff,
  };
}
async function freeze(root, o) {
  const base = o.curators
    ?.split(',')
    .map((n) => n.trim())
    .filter(Boolean) || [...CURATORS];
  const size = Number(o['batch-size'] || 10),
    people = o.people ? read(o.people) : {};
  check(
    unique(base) && Number.isInteger(size) && size >= 1 && size <= 10 && Boolean(o.groups) !== Boolean(o.seed),
    'Supply unique curators and either a seed or ordered groups.',
  );
  const files = fs
    .readdirSync(o.dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /\.(jpe?g|png|gif|webp|heic|tiff?)$/i.test(f.name))
    .map((f) => f.name);
  const order = (f) => digest([o.seed, f]);
  files.sort((a, b) => order(a).localeCompare(order(b)));
  const groups = o.groups
    ? read(o.groups)
    : Array.from({ length: Math.ceil(files.length / size) }, (_, i) => files.slice(i * size, i * size + size));
  check(
    Array.isArray(groups) &&
      unique(groups.flat()) &&
      groups.every((g) => Array.isArray(g) && g.length && g.length <= size && g.every((f) => files.includes(f))),
    'Bad ordered selection.',
  );
  const contextText = o.context ? fs.readFileSync(o.context, 'utf8') : '',
    template = o.prompt || DEFAULT_PROMPT_PATH;
  check(!credentialLike([base, contextText, people]), 'Unsafe study text.');
  const results = [];
  for (const names of groups) {
    const images = names.map((n) => path.join(o.dir, n));
    const photoPeople = names.map((file) => ({ file, people: [...new Set(sanitizePeople(people[file]))] }));
    const { finalCurators: curators } = finalizeCurators(base, photoPeople);
    const originals = images.map((f) => digest(fs.readFileSync(f)));
    const prompt = await buildPrompt(template, { images, curators, contextText });
    check(!contextText || prompt.prompt.includes(contextText), 'Template omitted context.');
    const p = await packet({ ...prompt, images, curators, photoPeople }, true);
    check(!contextText || p.prompt.includes(contextText), 'Source text changed during rendering.');
    check(!credentialLike([p.prompt, p.files]), 'Unsafe study text.');
    const meta = await metadata(p.content);
    for (const [i, file] of images.entries()) {
      check(digest(fs.readFileSync(file)) === originals[i], 'Image changed during freeze.');
      const { width, height, orientation = 1 } = await sharp(file).metadata();
      meta[i].original = { sha256: originals[i], filename: digest(names[i]), width, height, orientation };
    }
    const id = 'F' + (results.length + 1);
    results.push({
      id,
      frames: names.map((_, i) => id + ':' + (i + 1)),
      packet: seal(root, { ...p, meta }),
      input: digest(p),
    });
  }
  return {
    groups: results,
    base,
    seed: o.seed,
    context: digest(contextText),
    template: digest(fs.readFileSync(template)),
    replay: true,
  };
}
async function legacy(root, o) {
  const from = path.resolve(o.from);
  if (from === edition) return expanded(root, o.packets);
  const manifest = path.join(from, 'manifest.json');
  if (fs.existsSync(manifest) && read(manifest).format === 'photo-select-study-v1') {
    const c = open(from, read(manifest).cohort);
    for (const g of c.groups) if (g.packet) seal(root, open(from, g.packet));
    if (c.numeric) seal(root, open(from, c.numeric));
    if (c.archive) seal(root, open(from, c.archive));
    return c;
  }
  const archive = JSON.parse(
    execFileSync('python3', ['-B', kit, from], { maxBuffer: 5000000, stdio: ['ignore', 'pipe', 'pipe'] }),
  );
  const map =
    o.packets || (fs.existsSync(path.join(from, 'packets.json')) ? path.join(from, 'packets.json') : null);
  const paths = map ? read(map) : null;
  const groups = [],
    names = [];
  let base, context;
  for (const item of archive.groups) {
    const group = { ...item };
    groups.push(group);
    if (!paths) continue;
    const obj = read(path.resolve(path.dirname(map), paths[item.id]));
    const input = (obj.body || obj).input;
    check(digest(input) === item.input, 'Changed historical input.');
    const [a, b] = input[0].content,
      content = input[1].content;
    const roster = b.text.match(/- Curators: (.+)/)[1];
    const photoPeople = content.filter((_, i) => i % 2).map((x) => JSON.parse(x.text));
    const files = photoPeople.map((x) => x.filename);
    names.push(...files);
    const candidates = photoPeople.flatMap((x) => x.people || []).sort((a, b) => b.length - a.length);
    const curators = roster.split(', ').slice(0, 9);
    let rest = roster.slice(curators.join(', ').length);
    while (rest) {
      const next = candidates.find((n) => rest === ', ' + n || rest.startsWith(', ' + n + ', '));
      check(next, 'Unverified roster.');
      curators.push(next);
      rest = rest.slice(next.length + 2);
    }
    base ??= curators.slice(0, 9);
    context ??= digest(a.text);
    check(
      context === digest(a.text) && digest(curators.slice(0, 9)) === digest(base) && files.length === 10,
      'Historical prefix or roster mismatch.',
    );
    group.packet = seal(root, {
      files,
      curators,
      photoPeople,
      content,
      meta: await metadata(content),
      prefix: a.text,
      prompt: a.text + b.text,
      phase: 'triage',
    });
  }
  if (paths) check(unique(names) && names.length === 160, 'Repeated historical image.');
  return { groups, archive: seal(root, archive), base, context, replay: !!paths, legacy: true };
}
export async function create(root, cmd, o) {
  const c = cmd === 'freeze' ? await freeze(root, o) : await legacy(root, o);
  const cohort = seal(root, c);
  save(path.join(root, 'manifest.json'), { format: 'photo-select-study-v1', cohort });
  return { cohort, frames: c.groups.flatMap((g) => g.frames).length, replay: c.replay };
}
