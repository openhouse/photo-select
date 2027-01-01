import { describe, expect, it } from 'vitest';
import { digest } from '../src/core/anthropic.js';
import { salvage } from '../src/core/pairSalvage.js';
import { PAIR_PROFILE, readWire } from '../src/core/pairWire.js';

const files = ['1.jpg', '2.jpg'];
const decisions = files.map((filename, i) => ({ filename, decision: i ? 'aside' : 'keep', reason: 'Gesture' }));
const minutes = [{ speaker: 'A', text: 'What follows?' }];
const value = { minutes, decisions };
const draft = { ...value, minutes: [{ speaker: 'Guest', text: 'Consider “gesture”.' }] };

describe.each(['luna', 'meta'])('saved %s ballots', (role) => {
  const { model, reserveMicros } = PAIR_PROFILE[role];
  const wire = {
    files, role, roster: ['A'], reserveMicros, requestHash: digest('request'),
    model_sha256: digest(model), filenameHashes: files.map(digest),
  };
  const raw = (body = draft) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return role === 'luna' ? {
      id: 'resp_test', model, service_tier: 'flex', status: 'completed',
      usage: { input_tokens: 50000, output_tokens: 100, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } },
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    } : {
      id: 'meta-test', model, choices: [{ finish_reason: 'stop', message: { content: text } }],
      usage: { prompt_tokens: 50000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } },
    };
  };
  it('leaves strict results alone and replays only complete ballots with unchanged prices and evidence', () => {
    expect(salvage(wire, raw(value))).toBeNull();
    const original = raw(), before = structuredClone(original);
    const actual = salvage(wire, original);
    expect(actual).toMatchObject({ ...draft, warning: expect.any(String) });
    expect(() => readWire(wire, original)).toThrow(expect.objectContaining({ code: 'INVALID_REPLY', meter: actual.meter }));
    expect(actual.meter.costMicros).toBeGreaterThan(0);
    expect(salvage(wire, original)).toStrictEqual(actual);
    expect(original).toEqual(before);
  });

  it('does not supply missing speakers, questions or wording', () => {
    const damaged = [{ text: 'Here.' }, { speaker: 'A' }, { speaker: 'B', text: 'There.', extra: true }];
    expect(salvage(wire, raw({ decisions, minutes: damaged })).minutes).toEqual([
      { speaker: '', text: 'Here.' }, { speaker: 'A', text: '' }, { speaker: 'B', text: 'There.' },
    ]);
    expect(salvage(wire, raw({ decisions, minutes: [{ speaker: 'A', text: 'Stop.' }] })).decisions).toEqual(decisions);
  });

  it('separates an absent transcript from missing votes and preserves escaped punctuation', () => {
    const escaped = [{ speaker: 'Who', text: 'Does "speaker":"A" appear here?' }];
    expect(salvage(wire, raw({ minutes: escaped, decisions }))).toMatchObject({
      minutes: escaped, decisions, warning: 'unverified speaker',
    });
    expect(salvage(wire, raw({ decisions }))).toMatchObject({ minutes: [], decisions, warning: 'missing dialogue' });
    expect(salvage(wire, raw({ minutes }))).toBeNull();
  });

  it('accepts exactly matching repeats and only the observed alternate array label', () => {
    expect(salvage(wire, raw({ minutes, decisions: [...decisions, decisions[0]] }))).toMatchObject(value);
    expect(salvage(wire, raw({ minutes, 'decisions ordinarily': decisions }))).toMatchObject(value);
    for (const change of [{ reason: 'Other' }, { decision: 'aside' }, { extra: true }])
      expect(salvage(wire, raw({ minutes, decisions: [...decisions, { ...decisions[0], ...change }] }))).toBeNull();
  });

  it('discards one redundant camera timestamp only after exact coverage, without using its reason', () => {
    const expected = '20260101T103050000000Z-DSCF4321.jpg';
    const extra = { ...decisions[0], filename: '20260101T105849000000Z-DSCF4321.jpg', reason: 'Discard me' };
    const valid = [{ ...decisions[0], filename: expected }, decisions[1]];
    const recover = (requested, entries) => salvage(
      { ...wire, files: requested, filenameHashes: requested.map(digest) },
      raw({ minutes, decisions: entries }),
    );
    const requested = [expected, '2.jpg'];
    expect(recover(requested, [extra, ...valid])).toMatchObject({
      decisions: valid, warning: 'discarded redundant camera row',
    });
    for (const patch of [
      { decision: 'aside' }, { reason: ' ' }, { filename: extra.filename.replace('2026', '2025') },
      { filename: extra.filename.replace('4321', '4322') }, { filename: extra.filename.replace('105849', '255849') },
      { unknown: 'unsafe' }, { filename: undefined },
    ]) expect(recover(requested, [...valid, { ...extra, ...patch }])).toBeNull();
    expect(recover(requested, [extra, decisions[1]])).toBeNull();
    expect(recover(requested, [extra, extra, ...valid])).toBeNull();
    expect(recover(requested, [extra, ...valid, valid[0]])).toBeNull();
    const other = { ...valid[0], filename: expected.replace('103050', '113050') };
    expect(recover([...requested, other.filename], [extra, ...valid, other])).toBeNull();
  });

  it('rejects mismatched, ambiguous, partial, unsafe and malformed replies', () => {
    const key = 'sk-' + 'b'.repeat(30);
    for (const change of [{ filename: 'extra.jpg' }, { decision: 'KEEP' }, { reason: ' ' }, { reason: key }, { more: true }])
      expect(salvage(wire, raw({ ...draft, decisions: [{ ...decisions[0], ...change }, decisions[1]] }))).toBeNull();
    for (const body of [
      '{', {}, null, { ...draft, decisions: [decisions[0]] }, { ...draft, decisions: [decisions[0], decisions[0]] },
      { minutes, decisions: [...decisions, { ...decisions[0], filename: '10.jpg' }] },
      { ...draft, 'decisions ordinarily': decisions }, { ...draft, extra: true }, { ...draft, minutes: [{ text: key }] },
      JSON.stringify(draft).replace('"decisions":', '"decisions":[],"decisions":'),
      JSON.stringify(draft).replace('"keep"', '"aside","decis\\u0069on":"keep"'),
    ]) expect(salvage(wire, raw(body))).toBeNull();
  });

  it('fails closed on changed evidence, transport, usage, completion and tools', () => {
    for (const patch of [
      { request: { model } }, { model_sha256: digest('other') }, { filenameHashes: [] },
      { files: ['1.jpg','1.jpg'] }, { nativeReceipt: {} }, { reserveMicros: 1 },
    ]) expect(salvage({ ...wire, ...patch }, raw())).toBeNull();
    const tools = raw();
    if (role === 'luna') tools.output.push({ type: 'function_call' });
    else tools.choices[0].message.tool_calls = [{}];
    const refused = raw();
    if (role === 'luna') refused.status = 'incomplete';
    else refused.choices[0].message.refusal = 'Refused';
    for (const body of [
      tools, refused, { ...raw(), id: '' }, { ...raw(), model: 'wrong' }, { ...raw(), usage: {} },
      { ...raw(), reasoning_effort: 'wrong' }, role === 'luna' ? { ...raw(), service_tier: 'default' } : { ...raw(), choices: [] },
    ]) expect(salvage(wire, body)).toBeNull();
  });
});

describe('reviewed Meta short-label ballots',()=>{
  const names=Array.from({length:10},(_,i)=>'f'+i+'.jpg');
  const cases=names.map((_,i)=>({filename:'P'+String(i+1).padStart(2,'0')+'.jpg',decision:'keep',reason:'Symmetry'}));
  const labels={version:1,level:2,entries:names.map((f,i)=>[cases[i].filename,digest(f),digest('content'),digest('preview')])};
  const wire={files:names,filenameHashes:names.map(digest),labels,role:'meta',roster:['A'],requestHash:digest('request'),
    model_sha256:digest(PAIR_PROFILE.meta.model),reserveMicros:PAIR_PROFILE.meta.reserveMicros};
  wire.labelBinding=digest([labels,wire.requestHash,wire.role,wire.roster,names]);
  const txt=JSON.stringify({minutes:[{speaker:'A',text:'Intro'},...minutes],decisions:cases});
  const raw=text=>({id:'meta-test',model:PAIR_PROFILE.meta.model,choices:[{finish_reason:'stop',message:{content:text}}],
    usage:{prompt_tokens:50000,completion_tokens:100,prompt_tokens_details:{cached_tokens:0}}});
  it.each([['"keep","condition":"keep"'],['"keep","decision_note":""'],['"keep","decision":"keep"'],['"keep","deci\\u0073ion":"keep"']])('checks a redundant member %s',async field=>{
    const {reviewedMeta,readReceipt}=await import('../src/core/pairReceipt.js');
    const source=raw(txt.replace('"keep"',field)),stamp=digest(source);
    expect(()=>readReceipt(wire,source,{})).toThrow();
    const v=reviewedMeta(wire,source);
    expect(v.decisions.map(x=>x.filename)).toEqual(names);
    const receipt={reviewed:true,local:true,recovery:v.warning,rawHash:stamp,requestHash:wire.requestHash};
    expect(readReceipt(wire,source,receipt)).toEqual(v);
    expect(digest(source)).toBe(stamp);
    expect(()=>readReceipt(wire,source,{...receipt,rawHash:'changed'})).toThrow();
  });
  it('quarantines an ambiguous dialogue turn without rewriting the votes',async()=>{
    const {reviewedMeta}=await import('../src/core/pairReceipt.js');
    const v=reviewedMeta(wire,raw(txt.replace('"Intro"','"Intro","text":"Something else"')));
    expect(v.minutes).toEqual(minutes);expect(v.warning).toContain('turn 1');
  });
  it.each(['"keep","condition":"aside"','"keep","decision_note":"aside"','"keep","decision":"aside"','"keep","filename":"P02.jpg"','"keep","reason":"duplicate"','"keep","extra":""'])('rejects a changed or ambiguous ballot %s',async field=>{
    const {reviewedMeta}=await import('../src/core/pairReceipt.js');
    expect(()=>reviewedMeta(wire,raw(txt.replace('"keep"',field)))).toThrow();
  });
});
