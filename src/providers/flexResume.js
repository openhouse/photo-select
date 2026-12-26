import path from 'node:path';
import {constants} from 'node:fs';
import {mkdir, open, readFile, readdir, writeFile} from 'node:fs/promises';
import {isBillingLimitError} from '../core/providerErrors.js';
import {verifiedRead} from '../core/openaiProfiles.js';
import {existing} from './openaiQueue.js';
import {lock} from '../storage/native.js';
import {sha256} from '../core/knowledgeLive.js';

// Hold this OS lock through the last filing. A second writer must never
// mistake another live worker's pending request for an interrupted one.
export async function withFlexLock(level, run) {
  const { checkOwner } = await import('../pair/ownership.js');
  const root = path.join(level,'.batch');
  await mkdir(root,{recursive:true});
  const handle = await open(path.join(root,'flex-writer.lock'),
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    if (!await lock(handle,{wait:false}))
      throw Object.assign(Error('Photo Select is already working on this level.'),{code:'FLEX_BUSY'});
    checkOwner(level);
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

// A reader may already have logged an outcome when decision validation stopped.
// Bind all independent receipts before isolating the frozen group. A hold
// never implies that the API did or did not bill the request.
export const responseModelMatches=(value,model)=>typeof model==='string' &&
  (value===model || (value?.startsWith(model+'-') && /^-\d{4}-\d{2}-\d{2}$/.test(value.slice(model.length))));

async function outcome(root,row,role,safe,events,hasTicket,hasStatus,labels) {
  if (!events.length && !hasTicket && !hasStatus) return 'unknown';
  const [e]=events;
  if (events.length!==1 || role!=='reader' || e.cache_role!==role ||
      e.service_tier!=='flex' || e.endpoint!=='/v1/responses' ||
      row.method!=='POST' || row.url!==e.endpoint) throw uncertain();
  if (e.event==='submit_error' && e.status===520 && !e.batch_id && !e.usage &&
      !isBillingLimitError(e) && !e.code && !e.type && !hasTicket && !hasStatus) return '520';
  if (e.event!=='completed' || e.status!=='completed' || !hasTicket || !hasStatus ||
      !/^resp_[a-zA-Z0-9_-]+$/.test(e.batch_id)) throw uncertain();
  const ticket=await existing(path.join(root,'tickets',safe+'.ticket.json'));
  const status=await existing(path.join(root,'status',safe+'.status.json'));
  const result=await existing(path.join(root,'results',e.batch_id+'.jsonl'));
  const raw=result?.response?.body;
  if (ticket?.custom_id!==row.custom_id || ticket.batch_id!==e.batch_id ||
      ticket.cache_role!==role || ticket.model!==row.body.model || ticket.endpoint!==e.endpoint ||
      ticket.status!==e.status || ticket.service_tier!=='flex' ||
      !Array.isArray(ticket.used_images) || sha256(ticket.used_images)!==sha256(labels) ||
      !Number.isSafeInteger(ticket.required_cached_tokens) || ticket.required_cached_tokens<1 ||
      !verifiedRead(e.usage,ticket.required_cached_tokens) || result?.custom_id!==row.custom_id ||
      result.response?.status_code!==200 || [status,raw].some(r=>r?.id!==e.batch_id ||
        r.status!==e.status || r.service_tier!=='flex' || !r.usage || sha256(r.usage)!==sha256(e.usage)) ||
      !responseModelMatches(raw.model,ticket.model)) throw uncertain();
  return raw;
}

// For a stopped run, a primary claim with no verified decision can exclude exactly
// one complete frozen group. It never earns a receipt or a retry.
export async function interruptedGroups(root, order, active, pending, tickets, prior, safeId, reviews) {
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
    groups.set(digest,{group,role});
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
  const recorded=new Map();
  for (const line of ledger.split('\n').filter(Boolean)) {
    const event=JSON.parse(line);
    if (!recorded.has(event.custom_id)) recorded.set(event.custom_id,[]);
    recorded.get(event.custom_id).push(event);
  }
  // Avoid scanning gigabytes of previously completed image bodies. Only
  // a missing ticket or a still-active full group can be in this repair.
  const candidates=new Set([...groups.values()].map(({group})=>sha256(group.map(f=>path.basename(f)))));
  for (const file of await readdir(inputs)) {
    if (!file.startsWith('ps_') || !file.endsWith('.jsonl') || prior?.orphans.some(o=>o.file===file)) continue;
    const safe=file.slice(0,-6), name=safe+'.ticket.json', hasTicket=tickets.has(name);
    if (hasTicket) {
      const ticket=await existing(path.join(root,'tickets',name));
      if (!Array.isArray(ticket?.used_images) || !candidates.has(sha256(ticket.used_images))) continue;
    }
    const row=JSON.parse(await readFile(path.join(inputs,file),'utf8'));
    const digest=sha256([row.custom_id,row.body]);
    if (!groups.has(digest)) continue;
    const {group,role}=groups.get(digest);
    const user=row.body?.input?.at(-1);
    if (row.body?.service_tier!=='flex' || user?.role!=='user' || !Array.isArray(user.content) ||
        !row.custom_id?.startsWith('ps:') || safeId(row.custom_id)!==safe) throw uncertain();
    const labels=user.content.filter(c=>c.type==='input_text' && c.text?.startsWith('{'))
      .map(c=>JSON.parse(c.text).filename);
    if (labels.length!==group.length || user.content.filter(c=>c.type==='input_image').length!==group.length ||
        group.some((f,i)=>path.basename(f)!==labels[i] || isolated.has(f))) throw uncertain();
    const result=await outcome(root,row,role,safe,recorded.get(row.custom_id)||[],hasTicket,
      statuses.has(safe+'.status.json'),labels);
    reviews?.set(row.custom_id,{result,labels,model:row.body.model,effort:row.body.reasoning?.effort,digest});
    for (const f of group) isolated.add(f);
    groups.delete(digest);
  }
  if (groups.size) throw uncertain();
  return isolated;
}
