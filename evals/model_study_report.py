"""Offline, dependency-free cost chart and value-shaded comparison table."""
import math
from html import escape

COLORS = ["#8d4052", "#256b59", "#4264a2", "#704d99", "#bf672e", "#146e89"]


def matrix(results, ref):
    efforts = list(dict.fromkeys(["none", "low", "medium", "high", "xhigh", "max", "default"] +
                                  [k[1] for k in results]))
    headings = "".join(f"<th>{escape(e)}</th>" for e in efforts)
    lines = [f"<div><table><thead><tr><th>Model · route · trial</th>{headings}</tr></thead><tbody>"]
    for model, route, trial in dict.fromkeys((k[0], k[2], k[3]) for k in results):
        lines.append(f'<tr><th scope="row">{escape(model)} · {escape(route)} · {escape(trial)}</th>')
        for e in efforts:
            key = model, e, route, trial
            if key not in results:
                lines.append('<td>—</td>')
                continue
            cell = results[key]
            tone = round(95 - cell["recall"] * 70)
            color = "white" if tone < 42 else "#122425"
            border = "outline:3px double white;outline-offset:-5px" if key == ref else ""
            lines.append(f'<td style="background:hsl(191,55%,{tone}%);color:{color};{border}">'
                         f'{cell["recall"]:.1%}<br>{cell["hits"]}/105</td>')
        lines.append("</tr>")
    return "".join(lines) + "</tbody></table></div>"


def render(out, results, ref):
    entries = sorted(results.items(), key=lambda z: (z[1]["usd"], z[0]))
    models = sorted(set(k[0] for k in results))
    colors = {m: COLORS[i % len(COLORS)] for i, m in enumerate(models)}
    positive = [float(v["usd40"]) for k, v in entries if v["usd40"]]
    lo = math.floor(math.log10(min(positive)*0.94)*2)/2
    hi = math.ceil(math.log10(max(positive)*1.1))
    bottom = max(0, min(9, math.floor(min(r["recall"] for r in results.values())*10)))
    dx = 805/(hi-lo)
    dy = 310/(10-bottom)
    chart = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 980 460" role="img" '
             'aria-label="Reference recall by cost per 40 photographs. The rising line joins efficient settings.">',
             '<rect width="980" height="460" fill="#faf9f3"/>',
             '<g font-family="system-ui,sans-serif" fill="#183434" font-size="14">',
             '<text x="35" y="32" font-size="21" font-weight="bold">Photograph recall against Astra 6.3 max</text>',
             '<text x="945" y="31" text-anchor="end">160 frames · 105 reference keeps</text>']
    for i in range(bottom, 11):
        y = 59+(10-i)*dy
        chart.append(f'<path d="M81 {y}H942" stroke="#d6ded7"/><text x="71" y="{y+5}" text-anchor="end">{i*10}%</text>')
    for i in range(math.ceil(lo), hi+1):
        x = 127+(i-lo)*dx
        chart.append(f'<path d="M{x} 59V369" stroke="#d6ded7"/><text x="{x}" y="394" text-anchor="middle">${10**i:g}</text>')
    if len(positive) < len(entries):
        chart.append('<text x="82" y="394">$0</text>')
    marks, points, rows = [], [], []
    labels, dots, numbers = [], [], []
    for index, (key, v) in enumerate(entries):
        name = escape(" ".join(key))
        x = 127+(math.log10(float(v["usd40"]))-lo)*dx if v["usd40"] else 88
        y = 59+(1-v["recall"])*10*dy
        legend = "reference" if key == ref else "frontier" if v["frontier"] else ""
        label = f'{name} · {v["hits"]}/105 · ${v["usd40"]:.6f} per 40'
        dots.append((x, y))
        if v["frontier"]:
            points.append(f"{x},{y}")
        marks.append(f'<g id="p{index}"><title>{label}</title><circle cx="{x}" cy="{y}" r="5" '
                     f'fill="{colors[key[0]]}" stroke="{"#112e30" if legend else "#fff"}" stroke-width="2"/>'
                     f'<circle class="ring" cx="{x}" cy="{y}" r="11" fill="none" stroke="#111" opacity="0"/></g>')
        if v["frontier"] or key == ref:
            # Static chart numbers match the numbered table, even for overlapping dots.
            numbers.append((x, y, index+1))
        shade = round(95-64*v["recall"])
        contrast = "#fff" if shade < 45 else "#152532"
        precision = "—" if v["precision"] is None else f'{v["precision"]:.1%}'
        rows.append(f'<tr tabindex="0" data-point="p{index}"><td>{index+1}</td><th scope="row">'
                    f'<span style="color:{colors[key[0]]}">●</span> {name}</th><td>{legend}</td>'
                    f'<td>${v["usd40"]:.6f}</td><td style="background:hsl(182,46%,{shade}%);color:{contrast}">'
                    f'{v["hits"]}/105 · {v["recall"]:.1%}</td><td>{v["misses"]}</td><td>{v["extras"]}</td>'
                    f'<td>{precision}</td><td>{v["agreement"]:.1%}</td></tr>')
    for x, y, n in numbers:
        for ox, oy in [(-24, 4), (12, 4), (-8, -12), (-7, 20), (16, -13), (-26, 20)]:
            x2, y2 = x+ox, y+oy
            if not any(abs(x2+6-a)<18 and abs(y2-4-b)<13 for a,b in dots) and not any(
                    abs(x2-a)<23 and abs(y2-b)<17 for a,b,_ in labels):
                break
        labels.append((x2, y2, n))
    chart.append(f'<path d="M{" L".join(points)}" fill="none" stroke="#142e2d" stroke-width="2"/>')
    chart.extend(marks)
    for x, y, n in labels:
        chart.append(f'<text x="{x}" y="{y}" font-weight="bold" stroke="#faf9f3" '
                     f'stroke-width="3" paint-order="stroke">{n}</text>')
    chart.append('<text x="492" y="432" text-anchor="middle">Base USD per 40 photographs · log scale · numbered settings in table</text></g></svg>')
    svg = "\n".join(chart)
    (out / "frontier.svg").write_text(svg, encoding="utf-8")
    html = """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Photo Select · Matched study</title>
<style>
body{max-width:1080px;margin:2rem auto;padding:0 1rem;background:#faf9f3;color:#183434;font:16px system-ui}
h1{font: bold 34px Georgia,serif}svg{width:100%}div{overflow:auto}table{border-collapse:collapse;width:100%}
td,th{text-align:right;white-space:nowrap;padding:.45rem;font-size:14px;font-variant-numeric:tabular-nums}
th[scope]{text-align:left}tr{border-bottom:1px solid #d6ded7}tr:hover,tr:focus{background:#fce1a6}
</style><h1>Photo Select · Matched study</h1>
<p>Each setting saw the same 16 groups of ten. The line joins the lowest costs for increasing recall.
The reference compares with itself and is excluded from the frontier. Hover or focus a row to locate its point.</p>"""
    html += svg + matrix(results, ref) + """<p>Dark cells indicate higher recall. The double outline marks the reference.
A dash means no full result. The table below is sorted by base cost.</p><div><table><thead><tr><th>#</th><th>Model · effort · route · trial</th><th>Role</th>
<th>USD / 40</th><th>Recall</th><th>Misses</th><th>Extras</th><th>Precision</th><th>Agreement</th>
</tr></thead><tbody>""" + "\n".join(rows) + """</tbody></table></div>
<p>See coverage.csv for partial settings and failures. The subset, pair and decision files let you check
whether different settings saved the same frames. Agreement with a reference cannot establish editorial quality.</p>
<script>for (const r of document.querySelectorAll('tr[data-point]')) {
  const c = document.getElementById(r.dataset.point).querySelector('.ring')
  for(const e of ['focus','mouseenter']) r.addEventListener(e,()=>c.setAttribute('opacity','1'))
  for(const e of ['blur','mouseleave']) r.addEventListener(e,()=>c.setAttribute('opacity','0'))
}</script></html>"""
    (out / "index.html").write_text(html, encoding="utf-8")
