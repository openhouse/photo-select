// Optional, private visual eval. The default aggregate report never opens images.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { pathToFileURL } from 'node:url';
import { digest, check } from '../src/core/anthropic.js';
import { snapshot, sample, repeats } from './pair-reading.mjs';
import { readSafe } from '../src/pair/journal.js';

const labels = { both: 'Both keep', luna: 'Luna only', meta: 'Meta only', neither: 'Both aside' };
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export async function sheet(groups, archive, tip) {
  const trios = sample(groups);
  check(trios.length, 'No qualifying groups.');
  const preview = async frame => {
    const { filename, hash } = frame.item;
    check(filename === path.basename(filename), 'Invalid archive entry.');
    const file = path.join(archive, filename);
    check(fs.lstatSync(file).isFile(), 'Expected archive file.');
    const bytes = fs.readFileSync(file);
    check(digest(bytes) === hash, 'Archive mismatch. Review any replacement separately.');
    const thumb = await sharp(bytes).rotate().resize(720, 540, { fit: 'inside', withoutEnlargement: true }).jpeg().toBuffer();
    return 'data:image/jpeg;base64,' + thumb.toString('base64');
  };
  const reasons = f => `<p><b>Luna</b> ${escape(f.reasons[0])}</p><p><b>Meta</b> ${escape(f.reasons[1])}</p>`;
  const cards = [];
  for (const [i, group] of trios.entries()) {
    const full = groups.find(g => g.index === group.index).frames;
    const images = new Map();
    for (const frame of full) images.set(frame, await preview(frame));
    const row = (frames, render) => '<div class="row">' + frames.map(render).join('') + '</div>';
    const pic = (f, tag) => `<figure><img loading="lazy" src="${images.get(f)}" alt="Photograph ${tag}"><figcaption>${tag}</figcaption></figure>`;
    const letter = j => 'ABC'[j];
    cards.push(`<section><h2>Set ${String(i + 1).padStart(2, '0')}</h2>
      ${row(group.frames, (f,j) => pic(f,letter(j)))}
      <details><summary>Reveal the votes and reasons</summary>
      ${row(group.frames, (f,j) => `<article><h3>${letter(j)} · ${labels[f.vote]}</h3>
        ${reasons(f)}
        <small>Frame ${full.indexOf(f)+1} of 10</small></article>`)}
      <details><summary>See the original ten · group index ${group.index}</summary>
      <div class="ten">${full.map((f,j) => `<article>${pic(f, (j+1) + ' · ' + labels[f.vote])}
      <details><summary>Read reasons</summary>${reasons(f)}</details></article>`).join('')}</div></details>
      </details></section>`);
  }
  const examples = repeats(groups).filter(r => r.votes.size === 4).slice(0,3);
  if (examples.length) cards.push('<div id="repeat"></div>');
  for (const { rows, sameLabels } of examples) {
    const src = await preview(rows[0].frame);
    cards.push(`<section><h2>One photograph, four outcomes</h2>
      <div class="row"><figure><img loading="lazy" src="${src}" alt="Repeated photograph">
      <figcaption>${sameLabels ? 'Same people labels' : 'People labels vary'}</figcaption></figure>
      <p>These copies share a recorded file hash. What changes when a reader imagines a different place for this picture in the sequence?</p></div>
      ${rows.map(({index,position,frame}) => `<details><summary>${labels[frame.vote]} · group index ${index}, frame ${position}</summary>
      ${reasons(frame)}</details>`).join('')}</section>`);
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>Who kept the photograph?</title><style>
body{margin:4vw auto;width:92%;max-width:1450px;background:#f8f6ef;color:#12312e;font:17px/1.48 system-ui}
header,section{border-top:1px solid #355751;padding:1rem 0 2rem}h1,h2{font:normal clamp(2rem,5vw,5rem)/1.05 Georgia;margin:1rem 0}
h2{font-size:1.8rem}h3{color:#924126}header p{max-width:72ch}small,figcaption{font:600 13px/2 monospace}
.row,.ten{display:grid;grid-template-columns:repeat(3,1fr);gap:1rem}.ten{grid-template-columns:repeat(5,1fr);font-size:15px}
img{display:block;object-fit:contain;width:100%;aspect-ratio:4/3;background:#172321}figure{margin:0}article{overflow-wrap:anywhere}
summary{cursor:pointer;font-weight:650;padding:12px 0;color:#145752}summary:hover{text-decoration:underline}
@media(max-width:1050px){.ten{grid-template-columns:repeat(3,1fr)}}@media(max-width:720px){.row{grid-template-columns:1fr}.ten{grid-template-columns:1fr 1fr}}
</style><header><small>PHOTO SELECT　 /　 LEVEL 1　 /　 PRIVATE　 ·　 ${tip.hash.slice(0,12)}</small>
<h1>Who kept the photograph?</h1>
<p>Choose one both kept, one Luna kept alone and one Meta kept alone. Write down your three guesses before opening each set. Which detail decided it?</p>
<p>Then compare the two explanations with all ten frames. A model may describe a different photograph. Treat names and claims as unverified. Keep this file private.</p>
${examples.length ? '<a href="#repeat">Jump to repeated photographs with all four outcomes ↓</a>' : ''}</header>
${cards.join('')}</html>`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , workspace, archive, checkpoint] = process.argv;
  const { groups, tip } = await snapshot(workspace, readSafe(checkpoint));
  const out = fs.realpathSync('.');
  for (let d = out; ; d = path.dirname(d)) {
    check(!fs.existsSync(path.join(d, '.git')), 'Run from a private folder outside Git.');
    if (d === path.dirname(d)) break;
  }
  const dir = fs.statSync(out);
  check(dir.uid === process.getuid() && !(dir.mode & 0o077), 'Use a private output directory.');
  fs.writeFileSync('contact-sheet.html', await sheet(groups, archive, tip), { flag: 'wx', mode: 0o600 });
}
