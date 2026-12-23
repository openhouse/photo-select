"""Load historical decisions only after cross-checking the frozen numeric edition."""
from pathlib import Path
import csv
import json
import sys
from decimal import Decimal
import model_study as study

LABEL = dict(zip(study.RATES, ['Astra 6.3','Sol 6.2','Terra 6.1','Luna 6','MiMo Pro 2.6','MiMo Flash 2.6']))


def rows(path):
    with path.open(encoding='utf-8-sig', newline='') as handle:
        return list(csv.DictReader(handle))


def archive(root):
    data = study.archived()
    scored = study.compare(data, study.MATCHED)
    groups = [dict(id=g, frames=study.frames(g), input=study.GROUPS[g]['input_sha256']) for g in study.MATCHED]
    if (root/'Matched decisions.csv').exists():
        decisions = rows(root/'Matched decisions.csv')
        costs = rows(root/'Recall versus cost.csv')
        study.check(len(decisions) == 160 and len(costs) == 24, 'Wrong matched edition')
        joined = {}
        for r in decisions:
            g = study.MATCHED[int(r['group'])-1]
            study.check(r['source_group'] == g[1:] and r['sample'] == ('pilot' if g.startswith('P') else 'Stage I'), 'Wrong source group')
            frame = g[0]+':'+r['frame']
            study.check(frame not in joined and frame in study.frames(g), 'Bad frame join')
            joined[frame] = r
        for key, score in scored.items():
            model, effort, route, trial = key
            [c] = [r for r in costs if (r['model'], r['effort'], r['route']) == (LABEL[model], effort, route)]
            study.check(abs(Decimal(c['matched160_usd'])-score['usd']) <= Decimal('0.000000005'), 'Historical spend drift')
            for name, field in [('tp','hits'),('kept','kept'),('extra','extras'),('miss','misses'),('ref','reference'),
                                ('n','n'),('recall','recall'),('agreement','agreement'),('precision','precision'),('usd40','usd40')]:
                study.check(abs(float(c['matched160_'+name])-float(score[field])) < 5e-9,'Score changed')
            keeps = study.keep(data[key], study.MATCHED)
            for frame, r in joined.items():
                study.check(r[LABEL[model]+' '+effort] == ('keep' if frame in keeps else 'aside'), 'Changed decision')
        if (root/'New usage.csv').exists():
            actual = rows(root/'New usage.csv')
            arms = dict(zip('JKLMP', ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.3-astra', 'mimo-v2.6-pro']))
            verified = set()
            for item in actual:
                tag, _, effort = item['arm'].partition('-')
                effort = effort or ('default' if tag == 'P' else 'xhigh')
                group = 'S'+item['stage_group']
                [record] = [v[group] for k, v in data.items() if k[:2] == (arms[tag],effort) and k[-1]=='first']
                for field in ['input_tokens','cache_read','cache_write','output_tokens']:
                    study.check(record[field] == item[field], 'Changed historical meter')
                study.check(abs(Decimal(record['base_usd'])-Decimal(item['baseUSD'])) < Decimal('0.000000005'), 'Changed historical charge')
                verified.add((item['arm'],group))
            study.check(len(actual) == len(verified) == 204,'Coverage mismatch')
    else:
        for name in ['groups','pilot','stage','extension','baseline']:
            file = name+'.csv'
            study.check((root/file).read_bytes() == (study.ROOT/file).read_bytes(), 'Changed archive')
    repeats = []
    for k, records in data.items():
        if k[3] == 'first':
            continue
        overlap = [g for g in records if g in study.valid(records, [g]) and g in study.valid(data[study.REFERENCE], [g])]
        if overlap:
            repeats.append(dict(setting=' '.join(k), groups=overlap, missing=[g for g in study.MATCHED if g not in overlap],
                                **study.score(study.keep(data[study.REFERENCE], overlap), study.keep(records, overlap), 10*len(overlap))))
    extension = rows(study.ROOT/'extension.csv')
    return dict(groups=groups, repeats=repeats, extension=extension, reference=' '.join(study.REFERENCE),
                settings=[dict(id=' '.join(k), label=LABEL[k[0]]+' '+k[1]+(' '+k[3] if k[3]!='first' else ''),
                               model=k[0], effort=k[1], route=k[2], trial=k[3], rows={g:r for g,r in v.items() if g in study.MATCHED})
                          for k,v in data.items()])


if __name__ == '__main__':
    print(json.dumps(archive(Path(sys.argv[1]))))
