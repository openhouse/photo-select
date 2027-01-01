// Exercise the same receipt, journal and cost checks used by the paired runner.
// All filenames, accounts, votes and charges are synthetic.
import { describe, expect, it } from 'vitest';
import os from 'node:os';
import { digest } from '../src/core/anthropic.js';
import { labelBinding, labelMap, possibleOriginal } from '../src/core/pairLabels.js';
import { readReceipt, recoveredReply } from '../src/core/pairReceipt.js';
import { PAIR_PROFILE } from '../src/core/pairWire.js';
import { reserve } from '../src/core/pairedPlan.js';
import { compact, progress } from '../src/core/pairReadback.js';
import { eligibleLabel, levelBilling } from '../src/pair/levelRecovery.js';
import { Journal } from '../src/pair/journal.js';
import { reply } from './helpers/pairReply.js';

const names = Array.from({ length:10 }, (_, i) => 'shot-' + i + '.jpg');
const original = 'view_12345678901_o-2.jpg';
const item = filename => ({ filename, id:digest(filename), hash:digest('bytes'), preparedHash:digest('preview') });
function wire(files, short = false) {
  const w = { role:'meta', model_sha256:digest(PAIR_PROFILE.meta.model), requestHash:digest('request'),
    roster:['A'], reserveMicros:PAIR_PROFILE.meta.reserveMicros, files, filenameHashes:files.map(digest) };
  if (short) {
    w.labels = labelMap(1,files.map(item));
    w.labelBinding = labelBinding(w);
  }
  return w;
}

describe('RFC 0029 paired level recovery', () => {
  it('maps reordered aliases to their own files and rejects changed labels or bindings', async () => {
    const w = wire(names,true);
    const rows = w.labels.entries.map(([label]) => label).reverse();
    const raw = await reply(false,rows).json();
    const vote = readReceipt(w,raw,{});
    expect(vote.decisions.find(d => d.decision === 'keep').filename).toBe(names[8]);
    for (const files of [[...rows,rows[0]],rows.slice(1),['P11.jpg',...rows.slice(1)]]) {
      const bad = await reply(false,files).json();
      expect(() => readReceipt(w,bad,{})).toThrow();
      expect(recoveredReply(w,bad)).toBeNull();
    }
    const duplicate = structuredClone(raw);
    const msg = duplicate.choices[0].message;
    msg.content = msg.content.replace('"decisions":','"decisions":[],"decisions":');
    expect(() => readReceipt(w,duplicate,{})).toThrow();
    expect(recoveredReply(w,duplicate)).toBeNull();
    for (const change of [{role:'luna'},{roster:['B']},{requestHash:digest('another')}])
      expect(() => readReceipt({...w,...change},raw,{})).toThrow();
    w.labels.entries[0][2]=digest('altered');
    expect(() => readReceipt(w,raw,{})).toThrow();
  });

  it('checks exact hits, other levels, identically named alternatives and pending additions', async () => {
    const targets = [original,...names.slice(1)];
    const raw = await reply(false,['view-2.jpg',...names.slice(1)]).json();
    const ctx = {autoLevel:true, originals:new Map(targets.map(f => [digest(f),item(f)]))};
    const attempt = () => eligibleLabel(ctx,wire(targets),raw);
    expect(attempt()?.correction.target).toBe(original);
    const other = item('view_23456789012_o-2.jpg');
    ctx.originals.set(other.id,other);
    expect(attempt()?.correction.target).toBe(original);
    other.hash = digest('distinct bytes');
    expect(attempt()).toBeNull();
    ctx.originals.delete(other.id);
    ctx.pendingIntake = [other];
    expect(attempt()).toBeNull();
    ctx.pendingIntake = [];
    ctx.originals.set(digest('view-2.jpg'),item('view-2.jpg'));
    expect(attempt()).toBeNull();
  });

  it('refuses changes to the capture second, four digits, camera name, suffix or arbitrary fuzzy names', () => {
    const full='20250101T133000123456Z-DSCF1234.jpg';
    expect(possibleOriginal(full, full.replace('123456','123000'))).toBe(true);
    for (const wrong of ['133001123456Z-DSCF1234','133000120000Z-DSCF1234','133000123000Z-DSCF1235'])
      expect(possibleOriginal(full,'20250101T'+wrong+'.jpg')).toBe(false);
    expect(possibleOriginal('view_123_o.jpg','view.jpg')).toBe(false);
    expect(possibleOriginal(original,'view-3.jpg')).toBe(false);
  });

  function billing(n) {
    const j = new Journal(), groups = Array(n).fill({});
    j.set = (key,value) => j.apply(key,value,digest(value));
    for(let i=0;i<n;i++) {
      const hash=digest(['replacement',i]);
      const a={hash:digest(['original',i]),event:'HTTP_504'};
      const b={hash,event:'verified',micros:123,rawHash:digest(['raw',i]),responseId:digest(['response',i])};
      const bound=PAIR_PROFILE.luna.reserveMicros;
      const lane={reserve:bound,wire:{reserveMicros:bound},left:0,attempts:[a,b],
        routineFor:a.hash,replacementFor:a.hash,receipt:{hash}};
      j.set('1-'+i,{luna:lane,meta:{adopted:true,attempts:[]},joined:{buckets:{both:[1]}}});
    }
    return {ctx:{level:1,j,id:digest('test'),dir:os.tmpdir()},groups};
  }

  it('keeps 1,199 outstanding bounds charged once through replay and enforces every cap', () => {
    const {ctx,groups}=billing(1199);
    const seal=levelBilling(ctx,groups,false);
    expect(seal.open).toHaveLength(1199);
    expect(levelBilling(ctx,groups,true)).toEqual(seal);
    const bound=PAIR_PROFILE.luna.reserveMicros;
    const micros=1199*(bound+123), requests=1199*2;
    expect(ctx.j.used.luna).toEqual({micros,requests});
    const cap={micros:micros+2*bound, requests:requests+2};
    const quote=(total,luna=cap)=>reserve(ctx.j.used,{luna,meta:cap,total},{luna:bound},true);
    expect(quote(cap)).toEqual({luna:{micros:2*bound,requests:2}});
    for(const low of [{...cap,micros:cap.micros-1},{...cap,requests:cap.requests-1}]) {
      expect(quote(low)).toBeNull();
      expect(quote(cap,low)).toBeNull();
    }
  });

  it.each(['held','active','unpriced','unbound'])('prevents closure for %s work', defect => {
    const {ctx,groups}=billing(1);
    const lane=ctx.j.get('1-0').luna;
    if(defect==='held') lane.held='invalid';
    if(defect==='active') delete lane.attempts[0].event;
    if(defect==='unpriced') delete lane.attempts[1].micros;
    if(defect==='unbound') lane.reserve=1;
    expect(levelBilling(ctx,groups,false)).toBeNull();
    expect(ctx.j.get('level-billing-1')).toBeFalsy();
  });

  it('shows outstanding charges separately and removes them from pending only after settlement',()=>{
    const {ctx}=billing(1);
    const row=ctx.j.get('1-0');
    const state={rows:[['1-0',compact(row)]],status:{level:1,state:'complete',photos:1,levelRecovery:'auto'},
      policy:{caps:{total:{micros:10000000}}}, imageHolds:0};
    expect(progress(state,0)).toContain('Selection complete, billing pending');
    state.settlements=new Map([[row.luna.routineFor,500000]]);
    expect(progress(state,0)).not.toContain('pending');
    expect(progress(state,0)).toContain('$0.50 metered');
  });
});
