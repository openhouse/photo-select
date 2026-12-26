import { digest } from '../core/anthropic.js';

const html = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const pct = (n) => (Number.isFinite(n) ? (n * 100).toFixed(1) + '%' : '—');
const price = (n) => (Number.isFinite(n) ? '$' + n.toFixed(4) : '—');
const shell = (title) =>
  '<!doctype html><html lang="en"><meta charset=utf-8><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><title>' +
  title +
  '</title><style>' +
  'body{background:#f8f7ef;color:#162c2b;max-width:1100px;margin:auto;padding:2rem;font:16px/1.5 system-ui}h1,h2{font-family:Georgia,serif;line-height:1.1}h1{font-size:clamp(32px,4vw,54px)}small{letter-spacing:.14em}svg{width:100%}a{color:#075765}table{font-size:.9rem;border-collapse:collapse;min-width:100%;font-variant-numeric:tabular-nums}th,td{border-bottom:1px solid #ccd4cd;padding:.45rem;text-align:right}td:first-child,th:first-child{text-align:left}section{overflow:auto}tr:hover,tr:target{background:#f0dc98}figure{margin:0}img{width:100%;max-height:50vh;object-fit:contain}.sheet{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1rem}button,textarea{font:inherit;padding:.6rem}textarea{width:90%}pre{white-space:pre-wrap}article{margin-bottom:3rem}button{cursor:pointer}@media print{body{padding:0}svg{break-inside:avoid}section{overflow:visible}table{font-size:9px}td{print-color-adjust:exact}}</style><body><small>PHOTO SELECT &nbsp; / &nbsp; PRIVATE</small><h1>' +
  title +
  '</h1>';
const heat = (v) =>
  Number.isFinite(v)
    ? 'style="background:hsl(' +
      (45 + 170 * v) +
      ' 53% ' +
      (96 - 68 * v) +
      '%);color:' +
      (v > 0.65 ? 'white' : '#17292a') +
      '"'
    : '';
const table = (cols, body) =>
  '<section><table><tr>' +
  cols.map((k) => '<th>' + html(k) + '</th>').join('') +
  '</tr>' +
  body.join('') +
  '</table></section>';
export function render({ write, rows, groups, ref, paired, blind, reviewKeys }) {
  const n = groups.flatMap((g) => g.frames).length,
    points = rows.filter((r) => r.complete && r.recall != null);
  const log = (r) => Math.log10(Math.max(1e-6, r.usd40));
  const lo = Math.floor(Math.min(0, ...points.map(log))),
    hi = Math.ceil(Math.max(1, ...points.map(log)));
  const x = (v) => 80 + (845 * (v - lo)) / (hi - lo),
    y = (v) => 385 - v * 350;
  const link = (r) =>
    blind && reviewKeys.has(r.id) && r.complete && !r.same
      ? '../' + blind + '/pair-' + digest(r.id).slice(0, 16) + '.html'
      : '#r' + rows.indexOf(r);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 980 450" font-family="system-ui" font-size="15" role="img" aria-label="Cost per 40 photographs and reference recall">' +
    [0, 0.25, 0.5, 0.75, 1]
      .map(
        (t) =>
          '<path stroke="#cdd8d5" d="M80 ' +
          y(t) +
          'h845"/><text x="12" y="' +
          (5 + y(t)) +
          '">' +
          pct(t) +
          '</text>',
      )
      .join('') +
    Array.from(
      { length: hi - lo + 1 },
      (_, i) => '<text text-anchor="middle" x="' + x(lo + i) + '" y="410">$' + 10 ** (lo + i) + '</text>',
    ).join('') +
    '<text x="500" y="440" text-anchor="middle">Base USD per 40 photographs · logarithmic scale</text>' +
    '<polyline fill="none" stroke="#bc6028" stroke-width="3" points="' +
    points
      .filter((r) => r.frontier)
      .sort((a, b) => a.usd - b.usd)
      .map((r) => x(log(r)) + ',' + y(r.recall))
      .join(' ') +
    '"/>' +
    points
      .map(
        (r) =>
          '<a href="' +
          link(r) +
          '"><title>' +
          html(r.label) +
          ' · ' +
          price(r.usd40) +
          ' · ' +
          pct(r.recall) +
          '</title><g transform="translate(' +
          x(log(r)) +
          ',' +
          y(r.recall) +
          ')">' +
          (r.same
            ? '<rect x="-7" y="-7" width="14" height="14" fill="#19293b"/>'
            : '<circle r="6" stroke="white" fill="' + (r.frontier ? '#b84a0c' : '#137686') + '"/>') +
          '</g></a>',
      )
      .join('') +
    '</svg>';
  write('frontier.svg', svg);
  const efforts = [
    ...new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max', 'default', ...rows.map((r) => r.effort)]),
  ];
  const models = new Map();
  for (const r of rows) {
    const key = [r.model, r.route, r.trial].join(' ');
    if (!models.has(key)) models.set(key, {});
    const map = models.get(key);
    (map[r.effort] ??= []).push(r);
  }
  const matrix = table(
    ['Model · route · trial', ...efforts],
    [...models].map(
      ([key, m]) =>
        '<tr><th>' +
        html(key) +
        '</th>' +
        efforts
          .map((e) => {
            const cell = m[e] || [];
            return (
              '<td ' +
              heat(cell[0]?.complete ? cell[0].recall : null) +
              '>' +
              (cell
                .map((r) =>
                  r.complete
                    ? pct(r.recall) + '<br>' + r.hits + '/' + r.reference
                    : 'Missing ' + r.missing.join(' '),
                )
                .join('<br>') || '—') +
              '</td>'
            );
          })
          .join('') +
        '</tr>',
    ),
  );
  write(
    'index.html',
    shell('Which photographs came back?') +
      '<p>' +
      n +
      ' photographs · ' +
      html(ref?.label || 'No reference yet') +
      ' as reference · same pass shown as a square. Orange marks the frontier. ' +
      (blind
        ? 'Open a setting to review pairs.'
        : 'Run study review --blind with frozen packets to inspect the photographs.') +
      '</p>' +
      svg +
      matrix +
      '<h2>Selection and cost</h2>' +
      table(
        [
          'Setting',
          'Hits',
          'Miss',
          'Extra',
          'Recall',
          'Precision',
          'Agreement',
          'USD total',
          'USD / 40',
          'Read share',
        ],
        rows.map(
          (r, i) =>
            '<tr id="r' +
            i +
            '"><td><a href="' +
            link(r) +
            '">' +
            html(r.label) +
            '</a></td>' +
            (r.complete
              ? [
                  r.hits,
                  r.miss,
                  r.extra,
                  pct(r.recall),
                  pct(r.precision),
                  pct(r.agreement),
                  price(r.usd),
                  price(r.usd40),
                  pct(r.readShare),
                ]
                  .map((v) => '<td>' + v + '</td>')
                  .join('')
              : '<td colspan="9">Partial · ' + r.n + ' frames</td>') +
            '</tr>',
        ),
      ) +
      '<h2>Pairs</h2><p>Recall uses the indicated side as denominator. The interval is a paired bootstrap of the difference in reference recall. All amounts are base USD.</p>' +
      table(
        [
          'Left',
          'Right',
          'Agreement',
          'Left',
          'Right',
          'Missed by both',
          'Only L',
          'Only R',
          'Review',
          '95% interval',
        ],
        paired.map(
          (r) =>
            '<tr>' +
            [
              html(r.left),
              html(r.right),
              pct(r.agreement),
              pct(r.leftRecall),
              pct(r.rightRecall),
              r.sharedMiss,
              r.leftOnly,
              r.rightOnly,
              r.review,
              pct(r.delta025) + ' … ' + pct(r.delta975),
            ]
              .map((v) => '<td>' + v + '</td>')
              .join('') +
            '</tr>',
        ),
      ) +
      '</body></html>',
  );
}
function blindReader() {
  const lock = document.querySelector('#lock');
  const save = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          [...document.querySelectorAll('article')].map((a) => ({
            id: a.id,
            keeps: [...a.querySelectorAll('input:checked')].map((x) => x.value),
            reading: a.querySelector('textarea').value,
            ratings: a.querySelector('.ratings')?.value || null,
          })),
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'blind-reading.json';
    a.click();
  };
  lock.onclick = () => {
    if ([...document.querySelectorAll('textarea')].some((t) => !t.value.trim())) {
      alert('Enter a note for each sheet, including any empty selection.');
      return;
    }
    document.querySelectorAll('input,textarea').forEach((x) => (x.disabled = true));
    lock.disabled = true;
    save();
    for (const a of document.querySelectorAll('article')) {
      const data = JSON.parse(a.querySelector('script').textContent);
      const text = document.createElement('pre');
      text.textContent = JSON.stringify(data, null, 2);
      a.append(text);
      const ratings = document.createElement('textarea');
      ratings.className = 'ratings';
      ratings.placeholder =
        'Close looking, source fidelity, distinct voices, invented details and exceptional misses';
      a.append(ratings);
    }
    document.querySelector('#save').hidden = false;
    document.querySelector('#reveal').hidden = false;
  };
  document.querySelector('#save').onclick = save;
  document.querySelector('#reveal').onclick = () => (document.querySelector('#key').hidden = false);
}
export function review({ root, write, groups, matched, seed, open }) {
  const ref = matched.find((r) => r.same),
    frames = new Map();
  for (const g of groups) {
    const p = open(root, g.packet);
    frames.set(
      g.id,
      p.content
        .filter((b) => b.type === 'input_image')
        .map((b, i) => {
          const name = digest([seed, g.id, i]) + '.jpg';
          write(name, Buffer.from(b.image_url.split(',')[1], 'base64'));
          return (
            '<figure><img loading="lazy" alt="Frame ' +
            (i + 1) +
            '" src="' +
            name +
            '"><label><input type="checkbox" value="' +
            (i + 1) +
            '"> Keep frame ' +
            (i + 1) +
            '</label></figure>'
          );
        })
        .join(''),
    );
  }
  let index = shell('Blind contact sheets');
  const sequence = (key) => digest([seed, key]);
  const sorted = (xs, key) => [...xs].sort((a, b) => sequence(key(a)).localeCompare(sequence(key(b))));
  const key = [];
  for (const [i, c] of sorted(
    matched.filter((r) => !r.same),
    (r) => r.id,
  ).entries()) {
    const filename = 'pair-' + digest(c.id).slice(0, 16) + '.html';
    index += '<p><a href="' + filename + '">Comparison ' + (i + 1) + '</a></p>';
    const pair = sorted([ref, c], (r) => c.id + r.id);
    let page =
      shell('Comparison ' + (i + 1)) +
      '<p>Record your keeps first. Look for quiet images, near twins, peripheral figures and details that depend on the correspondence. Notes stay local.</p>';
    const mapping = [];
    for (const g of sorted(groups, (g) => c.id + g.id)) {
      const id = sequence([c.id, g.id]).slice(0, 10);
      mapping.push({ id, group: g.id, frames: g.frames });
      const data = pair.map((r) => {
        const v = r.rows[g.id],
          answer = v.answer ? open(root, v.answer) : {};
        return {
          choices: v.decisions,
          minutes: answer.minutes || 'No historical text',
          reasons: answer.decisions
            ? open(root, g.packet).files.map((f) => answer.decisions.find((d) => d.filename === f)?.reason)
            : undefined,
        };
      });
      page +=
        '<article id="' +
        id +
        '"><h2>Sheet ' +
        id +
        '</h2><div class="sheet">' +
        frames.get(g.id) +
        '</div><textarea aria-label="Independent reading" placeholder="Your independent reading"></textarea><script type="application/json">' +
        JSON.stringify(data).replaceAll('<', '\\u003c') +
        '</script></article>';
    }
    key.push({ filename, mapping, order: pair.map((r) => r.id) });
    write(
      filename,
      page +
        '<button id="lock">Lock, download and read both accounts</button> <button hidden id="save">Save review</button> <button hidden id="reveal">Reveal identities</button><p id="key" hidden>' +
        pair.map((r) => html(r.label)).join(' / ') +
        '</p><script>(' +
        blindReader.toString() +
        ')()</script></body></html>',
    );
  }
  write('index.html', index + '</body></html>');
  write('reviewer-key.json', JSON.stringify({ seed, key }));
}
