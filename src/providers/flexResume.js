import path from 'node:path';
import {constants} from 'node:fs';
import {mkdir, open, readFile, readdir, writeFile} from 'node:fs/promises';
import {lock} from '../storage/native.js';
import {sha256} from '../core/knowledgeLive.js';

// Hold this OS lock through the last filing. A second writer must never
// mistake another live worker's pending request for an interrupted one.
export async function withFlexLock(level, run) {
  const root = path.join(level,'.batch');
  await mkdir(root,{recursive:true});
  const handle = await open(path.join(root,'flex-writer.lock'),
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    if (!await lock(handle,{wait:false}))
      throw Object.assign(Error('Photo Select is already working on this level.'),{code:'FLEX_BUSY'});
    return await run();
  } finally { await handle.close(); }
}

export const holdPath = level => path.join(level,'.batch','prior-hold-v1.json');

export async function rememberPriorHold(level, prior) {
  if (!prior) return;
  const file = holdPath(level);
  try { await writeFile(file,prior.text,{mode:0o600,flag:'wx'}); }
  catch (e) {
    if (e.code!=='EEXIST') throw e;
    if (sha256(await readFile(file,'utf8'))!==prior.digest) throw Error('Changed prior hold.');
  }
}

const uncertain = () => Error('Uncertain prior request. Cannot verify the complete interrupted Flex group.');

// For a stopped run, a primary claim with no outcome can exclude exactly
// one complete frozen group. It never earns a receipt or a retry.
export async function interruptedGroups(root, order, active, pending, tickets, prior, safeId) {
  const isolated = new Set();
  if (!pending.size) return isolated;
  if (!order?.flex || !Array.isArray(order.queue) || order.orderHash!==sha256(order.queue) ||
      !Number.isSafeInteger(order.batchSize) || order.batchSize<1) throw uncertain();
  const groups = new Map();
  for (let i=0;i<order.queue.length;i+=order.batchSize) {
    const group=order.queue.slice(i,i+order.batchSize);
    const claim='flex-v1-'+sha256([group,false])+'.json';
    if (!pending.has(claim)) continue;
    const {digest,role,...other}=pending.get(claim) || {};
    if (!['seed','probe','reader'].includes(role) || !/^[a-f0-9]{64}$/.test(digest) || Object.keys(other).length ||
        !group.every(f=>active.has(path.basename(f))) || groups.has(digest)) throw uncertain();
    groups.set(digest,group);
  }
  if (groups.size!==pending.size) throw uncertain();

  const inputs=path.join(root,'inputs');
  const statuses=new Set(await readdir(path.join(root,'status')).catch(e=>{
    if (e.code!=='ENOENT') throw e;
    return [];
  }));
  const ledger=await readFile(path.join(root,'jobs.ndjson'),'utf8').catch(e=>{
    if (e.code!=='ENOENT') throw e;
    return '';
  });
  const recorded=new Set(ledger.split('\n').filter(Boolean).map(line=>JSON.parse(line).custom_id));
  for (const file of await readdir(inputs)) {
    if (!file.startsWith('ps_') || !file.endsWith('.jsonl') ||
        tickets.has(file.slice(0,-6)+'.ticket.json') || prior?.orphans.some(o=>o.file===file)) continue;
    const row=JSON.parse(await readFile(path.join(inputs,file),'utf8'));
    const digest=sha256([row.custom_id,row.body]);
    const group=groups.get(digest);
    if (!group) continue;
    const user=row.body?.input?.at(-1);
    if (row.body?.service_tier!=='flex' || user?.role!=='user' || !Array.isArray(user.content) ||
        !row.custom_id?.startsWith('ps:') || safeId(row.custom_id)+'.jsonl'!==file ||
        recorded.has(row.custom_id) || statuses.has(safeId(row.custom_id)+'.status.json')) throw uncertain();
    const labels=user.content.filter(c=>c.type==='input_text' && c.text?.startsWith('{'))
      .map(c=>JSON.parse(c.text).filename);
    if (labels.length!==group.length || user.content.filter(c=>c.type==='input_image').length!==group.length ||
        group.some((f,i)=>path.basename(f)!==labels[i] || isolated.has(f))) throw uncertain();
    for (const f of group) isolated.add(f);
    groups.delete(digest);
  }
  if (groups.size) throw uncertain();
  return isolated;
}
