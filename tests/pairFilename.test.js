import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, it, expect} from 'vitest';
import {digest} from '../src/core/anthropic.js';
import {PAIR_PROFILE,readWire} from '../src/core/pairWire.js';
import {readReceipt} from '../src/core/pairReceipt.js';
import {Journal,put} from '../src/pair/journal.js';
import {restoreFilename} from '../src/pair/filename.js';
import {main} from '../src/pair/cli.js';

let root;
afterEach(()=>{ if(root)fs.rmSync(root,{recursive:true,force:true}); root=null; });
const stamp = '20260203T145234000000Z-FFA79025-DEAD-4269-ABCD-45AC01D24C38';
async function fixture(specs=[[stamp, '-244-0000083F1201C30D']]) {
  root=fs.mkdtempSync(path.join(os.tmpdir(),'uuid-reply-'));
  const dir=path.join(root,'level-001','replies');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const id=digest('plan'), key='1-0', roster=['A'];
  const doc={digest:id,plan:{root,groups:[],inv:{items:[]}}};
  const j=await Journal.open(root,id,true);
  const rev={plan:id,attempts:[]},targets=[],raw=[];
  for(const [stem,tail] of specs){
  const key='1-'+targets.length;
  const files=[stem+tail+'.jpg',...Array.from({length:9},(_,i)=>key+'-'+i+'.jpg')];
  const ids=files.map(digest);
  doc.plan.groups.push({ids,roster});
  doc.plan.inv.items.push(...files.map(filename=>({filename,id:digest(filename),hash:digest('bytes'+filename)})));
  const lane=role=>{
    const {model,reserveMicros}=PAIR_PROFILE[role], requestHash=digest(role);
    const wire={role,model_sha256:digest(model),files,roster,reserveMicros,requestHash,filenameHashes:ids};
    const r={attempts:[],left:0,reserve:reserveMicros,wire};
    for(let i=0;i<(role==='luna'?2:1);i++){
      const decisions=files.map((f,n)=>({filename:role==='luna'&&!n?stem+'.jpg':f,decision:(i===1&&n===1)||n===0?'keep':'aside',reason:'Composition'}));
      const text=JSON.stringify({minutes:[{speaker:'A',text:'What follows?'}],decisions});
      const data=role==='luna'?{model,id:'resp_'+i+key,status:'completed',service_tier:'flex',
        usage:{input_tokens:50000,output_tokens:100,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}},
        output:[{type:'message',content:[{type:'output_text',text}]}]}:
        {model,id:'test-peer'+key,choices:[{finish_reason:'stop',message:{content:text}}],
        usage:{prompt_tokens:50000,completion_tokens:100,prompt_tokens_details:{cached_tokens:0}}};
      const hash=digest([id,key,role,requestHash,i]), rawHash=digest(data);
      put(path.join(dir,hash+'.json'),data);
      const a={hash,rawHash,responseId:digest([role,data.id])};
      try{
        const result=readWire(wire,data);
        a.micros=result.costMicros; a.event='verified';
        r.receipt={hash,rawHash,requestHash}; r.decisions=result.decisions;
      }catch(e){
        raw[i]=data; a.micros=e.meter.costMicros; a.event=r.held='invalid';
      }
      r.attempts.push(a);
    }
    if(role==='luna') r.replacementFor=r.attempts[0].hash;
    return r;
  };
  const luna=lane('luna'),meta=lane('meta');
  targets.push(luna.attempts[1].hash);rev.attempts.push(luna.attempts[0].hash);
  j.set(key,{luna,meta});
  }
  rev.filenameAttempt=targets.length===1?targets[0]:digest(targets.sort());
  return {doc,j,rev,raw,key};
}
it('only replays the permitted second reading and never spends or edits a peer',async()=>{
  const {doc,j,rev,raw,key}=await fixture();
  const used=structuredClone(j.used), old=structuredClone(j.get(key)), h=j.hash;
  restoreFilename(doc,j,rev,false);
  expect(j.hash).toBe(h);
  j.set('filename-upgrade',rev);
  restoreFilename(doc,j,rev,true);
  const {luna,meta}=j.get(key);
  expect(meta).toEqual(old.meta);
  expect(luna.attempts).toEqual(old.luna.attempts);
  expect(luna.held).toBeUndefined();
  expect(luna.decisions[1].decision).toBe('keep');
  expect(luna.decisions[0].filename).toBe(luna.wire.files[0]);
  expect(luna.receipt.hash).toBe(rev.filenameAttempt);
  expect(readReceipt(luna.wire,raw[1],luna.receipt).decisions).toEqual(luna.decisions);
  expect(j.used).toEqual(used);
  const replay=await Journal.open(root,doc.digest);
  restoreFilename(doc,replay,rev,true);
  expect(replay.hash).toBe(j.hash);
});
it('rejects a stale grant, missing approval, changed reply, conflicting name or unverifiable peer',async()=>{
  const {doc,j,rev,key}=await fixture();
  const old=structuredClone(j.get(key)),h=j.hash;
  expect(()=>restoreFilename(doc,j,rev,true)).toThrow();
  expect(()=>restoreFilename(doc,j,{...rev,attempts:[]},false)).toThrow();
  expect(()=>restoreFilename(doc,j,{...rev,filenameAttempt:rev.attempts[0]},false)).toThrow();
  doc.plan.inv.items.push({filename:stamp+'.jpg',id:digest(stamp+'.jpg')});
  expect(()=>restoreFilename(doc,j,rev,false)).toThrow();
  doc.plan.inv.items.pop();
  expect(j.hash).toBe(h);
  for(const change of [x=>x.luna.attempts[0].rawHash=digest('fake'),x=>x.luna.attempts[1].micros++,
      x=>x.meta.decisions.pop(),x=>x.luna.left++,x=>x.luna.wire.files.reverse()]){
    const wrong=structuredClone(old);change(wrong);j.set(key,wrong);
    expect(()=>restoreFilename(doc,j,rev,false)).toThrow();
  }
});
it('requires an exact filename attempt with a stopped tip, separate from any paid upgrade',async()=>{
  const args=['upgrade','--workspace','/missing','--approve','p','--release','r','--workers','256','--recover-filename'];
  await expect(main([...args,digest('test')])).rejects.toThrow(/stopped tip/);
  await expect(main([...args,'abc','--stopped-tip','h'])).rejects.toThrow(/filename/);
  await expect(main([...args,digest('test'),'--stopped-tip','h','--recover-held'])).rejects.toThrow(/stopped tip/);
});
it('binds the exact multi-group set and rejects a different image behind a matching copied filename',async()=>{
  const {doc,j,rev}=await fixture([[stamp,'-244-0000083F1201C30D'],
    ['20180910T140700000000Z-parade_12345678901_o','_13579246801_o']]);
  const inv=doc.plan.inv.items;
  const photo=inv[10], filename=photo.filename.replace('.jpg',' (1).jpg');
  const extra={filename,id:digest(filename),hash:digest('different image')};
  inv.push(extra);
  j.set('filename-upgrade',rev);
  const before=j.hash;
  expect(()=>restoreFilename(doc,j,rev,true)).toThrow();
  expect(j.hash).toBe(before);
  extra.hash=photo.hash;
  expect(()=>restoreFilename(doc,j,{...rev,filenameAttempt:digest('wrong')},false)).toThrow();
  const used=structuredClone(j.used);
  restoreFilename(doc,j,rev,true);
  expect(j.get('1-0').luna.receipt).toBeDefined();
  expect(j.get('1-1').luna.decisions[0].filename).toBe(photo.filename);
  expect(j.used).toEqual(used);
  const after=j.hash;
  restoreFilename(doc,j,rev,true);
  expect(j.hash).toBe(after);
});
it('keeps a missing debit open even when a replacement with a padded timestamp verifies',async()=>{
  const {doc,j,rev,key}=await fixture([['20260703T123459123000000Z-IMG_5713','']]);
  const row=structuredClone(j.get(key));
  row.luna.wire.files[0]='20260703T123459123000Z-IMG_5713.jpg';
  const name=row.luna.wire.files[0];
  const id=digest(name);
  doc.plan.inv.items[0]={filename:name,id};
  doc.plan.groups[0].ids[0]=id;
  for(const role of ['luna','meta']){
    row[role].wire.filenameHashes[0]=id;
    row[role].wire.files[0]=name;
  }
  const file=a=>path.join(root,'level-001','replies',a.hash+'.json');
  const prev=row.luna.attempts[0];
  fs.unlinkSync(file(prev));
  row.luna.attempts[0]={hash:prev.hash,event:'uncertain'};
  delete row.luna.receipt;delete row.luna.decisions;row.luna.held=row.luna.attempts[1].event="invalid";
  const p=row.meta.attempts[0];
  const meta=JSON.parse(fs.readFileSync(file(p),'utf8'));
  const body=JSON.parse(meta.choices[0].message.content);
  body.decisions[0].filename=name;
  meta.choices[0].message.content=JSON.stringify(body);
  fs.writeFileSync(file(p),JSON.stringify(meta));
  p.rawHash=row.meta.receipt.rawHash=digest(meta);
  row.meta.decisions=body.decisions;
  j.set(key,row); j.set('filename-upgrade',rev);
  const used=structuredClone(j.used);
  const {unresolvedAttempts}=await import('../src/pair/ownership.js');
  const open=unresolvedAttempts(j);
  restoreFilename(doc,j,rev,true);
  expect(open).toHaveLength(1);
  expect(unresolvedAttempts(j)).toEqual(open);
  expect(j.used).toEqual(used);
  const lane=j.get(key).luna;
  expect(lane.receipt.recovery).toContain('trailing timestamp zeros');
  const {verifiedFilenameReplacement}=await import('../src/pair/filename.js');
  expect(verifiedFilenameReplacement(j,open[0])).toBe(true);
  expect(verifiedFilenameReplacement(j,{...open[0],attempt:digest('unrelated')})).toBe(false);
  const tampered=structuredClone(j.get(key));tampered.luna.decisions.pop();j.set(key,tampered);
  expect(verifiedFilenameReplacement(j,open[0])).toBe(false);
});
