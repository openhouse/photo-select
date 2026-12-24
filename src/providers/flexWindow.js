import path from 'node:path';
import {holdPath, interruptedGroups} from './flexResume.js';
import {readFile, writeFile, readdir, unlink} from 'node:fs/promises';
import {sha256} from '../core/knowledgeLive.js';
import {verifiedRead} from '../core/openaiProfiles.js';
import {existing, replace, verifyDecisions} from './openaiQueue.js';
import {isBillingLimitError} from '../core/providerErrors.js';

const held = reason => Error('Reconcile Flex work before continuing. ' + reason);

// One dispatcher per level. Only its pump can admit a request. Jobs may finish
// in any order, and a newly available worker can join the same warm window.
export class FlexWindow {
  waiting = [];
  active = 0;
  role = 'seed';

  constructor(controller) { this.control = controller; }

  add(key, send) {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiting.push({key,send,resolve,reject});
      void this.pump();
    });
  }

  pause() {
    this.stop(Object.assign(Error('Paused. Rerun the same command to resume.'),{code:'FLEX_PAUSED'}));
  }

  stop(error) {
    this.failure ??= error;
    for (const job of this.waiting.splice(0)) job.reject(this.failure);
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    const c = this.control;
    try {
      while (this.waiting.length && this.active < c.targetConcurrency) {
        const job = this.waiting[0];
        if (this.active && (job.key !== this.key || this.role !== 'reader')) break;
        await c.waitToStart(job.key);
        if (this.failure || this.active >= c.targetConcurrency) break;
        const start = c.now();
        if (job.key !== this.key || start < this.last || start - this.last >= 1_800_000) {
          if (this.active) break;
          this.key = job.key;
          this.role = 'seed';
          this.last = start;
        }
        this.waiting.shift();
        this.active++;
        void this.execute(job, this.role, start);
      }
    } catch (error) { this.stop(error); }
    finally { this.pumping = false; }
  }

  async execute(job, role, start) {
    try {
      const handle = await job.send(role);
      this.last = Math.max(this.last, start);
      this.role = role === 'seed' ? 'probe' : 'reader';
      this.control.observe({...handle.adaptiveObservation, cacheHit:role==='seed'?undefined:true});
      job.resolve(handle);
    } catch (error) {
      this.control.observe({error,...error.adaptiveObservation});
      this.stop(error);
      job.reject(error);
    } finally {
      this.active--;
      void this.pump();
    }
  }
}

async function namesIn(dir) {
  try { return await readdir(dir); }
  catch (e) { if (e.code!=='ENOENT') throw e; return []; }
}

// A prior hold can only subtract work. Never turn a ledger entry into a
// decision, a successful receipt or permission to send the same image again.
export async function readPriorHold(level, file, digest) {
  const root=path.join(level,'.batch');
  const sealed=await existing(path.join(root,'flex-settled-v1.json'));
  let text;
  try { text = await readFile(file || holdPath(level),'utf8'); }
  catch (e) { if (!sealed && !file && e.code==='ENOENT') return; throw e; }
  if (!file) {
    const order=await existing(path.join(level,'.batch','queued-order-v1.json'));
    if (!order?.flex) throw held('Prior hold has no matching Flex queue.');
    digest=sha256(text); // resumeOrder checks this digest against the original selection.
  }
  if (sha256(text)!==digest) throw held('Prior hold digest mismatch.');
  const plan = JSON.parse(text);
  if (plan?.version!==1 || plan.levelDir!==path.resolve(level) ||
      !Array.isArray(plan.hold) || !plan.hold.length || !Array.isArray(plan.orphans) ||
      plan.hold.some(n=>typeof n!=='string' || !n || n!==path.basename(n)) ||
      new Set(plan.hold).size!==plan.hold.length) throw held('Invalid prior hold or level.');
  const closed=sealed?.record;
  if (sealed) {
    if (file || closed?.version!==1 || sealed.digest!==sha256(closed) || closed.prior!==digest ||
        closed.order!==sha256(await existing(path.join(root,'queued-order-v1.json'))) ||
        closed.packet!==sha256(await existing(path.join(root,'flex-review-v1.json'))))
      throw held('Changed settlement evidence.');
    // Later rounds may have moved a keeper again. Check its immutable move
    // receipt here instead of assuming the photo is still in the first folder.
    for (let i=0;i<closed.moves.length;i+=16) {
      await Promise.all(closed.moves.slice(i,i+16).map(async ([n,vote,id,hash])=>{
        if (!['keep','aside'].includes(vote) || path.basename(n)!==n) throw held('Invalid settled path.');
        const key=sha256(n),dir=path.dirname(level);
        const receipt=await existing(path.join(dir,'_'+vote,'.photo-materialization',key.slice(0,2),key+'.json'));
        const move=receipt?.current;
        if (receipt?.name!==n || receipt.pending || move?.outcome!=='moved' || move.operationId!==id ||
            move.sha256!==hash || move.role!=='_'+vote || move.sourcePath!==path.join(dir,n))
          throw held('Changed settlement move receipt.');
      }));
    }
  }
  return {text,digest,closed,names:new Set(closed?[]:plan.hold),orphans:plan.orphans};
}

function heldInput(prior, file, line, row, active) {
  const match = prior?.orphans.find(o=>o.file===file && o.custom_id===row.custom_id);
  if (!match || match.hash!==sha256(line)) return false;
  const user = row.body?.input?.at(-1);
  if (user?.role!=='user' || !Array.isArray(user.content)) return false;
  const labels = user.content.filter(c=>c.type==='input_text' && c.text?.startsWith('{'))
    .map(c=>JSON.parse(c.text).filename);
  return labels.length>0 && labels.length===user.content.filter(c=>c.type==='input_image').length &&
    sha256(labels)===sha256(match.images) &&
    labels.every(n=>typeof n==='string' && path.basename(n)===n && !active.has(n));
}

export async function checkHistory(level, files, order, prior, safeId) {
  const resuming=Boolean(order?.flex), pending=new Map();
  const root = path.join(level,'.batch');
  const active = new Set(files.map(f=>path.basename(f)));
  if (prior && [...prior.names].some(n=>active.has(n))) throw held('Prior hold in active queue.');
  const names = await namesIn(path.join(root,'tickets'));
  const ids = new Set(), tickets = new Set(names);
  for (const name of names) {
    if (resuming && !name.startsWith('flex-v1-')) continue;
    const ticket = await existing(path.join(root,'tickets',name));
    if (resuming) {
      if (!ticket?.result || !ticket.id) pending.set(name,ticket);
      continue;
    }
    ids.add(ticket?.custom_id);
    if (!Array.isArray(ticket?.used_images) || !ticket.used_images.length ||
        ticket.used_images.some(f=>typeof f!=='string' || !f || active.has(path.basename(f))))
      throw held('Unresolved prior ticket in this level.');
  }
  if (prior?.closed) {
    if (prior.closed.moves.some(([n])=>active.has(n))) throw held('Settled photo returned.');
    for (const [name,digest] of prior.closed.claims) {
      if (!pending.has(name) || sha256(pending.get(name))!==digest) throw held('Changed settled claim.');
      pending.delete(name);
    }
  }
  if (prior) {
    for (const row of prior.orphans) {
      if (path.basename(row.file)!==row.file) throw held('Invalid prior hold file.');
      const text = await readFile(path.join(root,'inputs',row.file),'utf8');
      if (!text.trim().split('\n').some(line=>heldInput(prior,row.file,line,JSON.parse(line),active)))
        throw held('Changed prior hold input.');
    }
  }
  if (resuming) return interruptedGroups(root,order,active,pending,tickets,prior,safeId);
  for (const name of await namesIn(path.join(root,'inputs'))) {
    if (!name.endsWith('.jsonl') || tickets.has(name.replace(/\.jsonl$/,'.ticket.json'))) continue;
    const input = await readFile(path.join(root,'inputs',name),'utf8');
    if (!input.trim() || input.trim().split('\n').some(line=>{
      const row=JSON.parse(line);
      return !ids.has(row.custom_id) && !heldInput(prior,name,line,row,active);
    }))
      throw held('Input without acknowledgement.');
  }
}

// The claim binds the original group to the exact wire bytes, including image
// data and people tags. Replaying a receipt never establishes cache warmth.
export async function dispatchFlex(window, item, send, ledger, extract) {
  const handle = await attempt(window,item,role=>send(item,role),ledger,extract);
  try { verifyDecisions(handle,false); }
  catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    if (item.repair) throw Object.assign(held('Invalid JSON after one repair.'),
      {code:'INVALID_JSON',repair_suggestion:{type:'repair_suggestion',patch:''}});
    const customId = 'repair-'+sha256(item.customId);
    const retry = await dispatchFlex(window,{...item,repair:true,customId,safe:customId},send,ledger,extract);
    if (!retry.reused) await ledger(item.dirs.base,{event:'retry_recovered',custom_id:item.customId});
    return retry;
  }
  return handle;
}

async function attempt(window, item, send, ledger, extract) {
  const {dirs, customId, safe, model, images, responsesRequest:req} = item;
  const {body,used,requiredCachedTokens} = req;
  if (!body.prompt_cache_key || body.prompt_cache_options?.ttl!=='30m' ||
      !images.length || sha256(images)!==sha256(used)) throw held('Changed prefix or image list.');
  const key = sha256([dirs.base,model,body.prompt_cache_key,body.text,body.reasoning,body.prompt_cache_options]);
  const digest = sha256([customId,{...body,service_tier:'flex'}]);
  const claim = path.join(dirs.tickets,'flex-v1-'+sha256([images,Boolean(item.repair)])+'.json');
  const ticketPath = path.join(dirs.tickets,safe+'.ticket.json');
  const ticket = await existing(ticketPath);
  const saved = await existing(claim);
  if (saved!==undefined) {
    if (saved?.digest!==digest || !saved.result || !['seed','probe','reader'].includes(saved.role)) throw held('Changed or uncertain request.');
    if (!/^resp_[a-zA-Z0-9_-]+$/.test(saved.id) || ticket?.model!==model ||
        ticket.service_tier!=='flex' || ticket.status!=='completed' || ticket.cache_role!==saved.role)
      throw held('Unverified ticket.');
    const line = await readFile(path.join(dirs.results,saved.id+'.jsonl'),'utf8');
    const {custom_id,response} = JSON.parse(line);
    const result = response.body;
    if (sha256(line)!==saved.result || ticket?.custom_id!==customId || ticket.batch_id!==saved.id ||
        custom_id!==customId || result.id!==saved.id || result.service_tier!=='flex' ||
        !verifiedRead(result.usage,requiredCachedTokens,saved.role==='seed')) throw held('Unverified result.');
    const parsed = extract(result,{customId});
    await ledger(dirs.base,{event:'reused',custom_id:customId,batch_id:saved.id});
    return {reused:true,customId,model,used,ticketPath,batchId:saved.id,serviceTier:'flex',
      completedResult:{raw:parsed.text,json:parsed.json,usage:result.usage}};
  }
  if (ticket!==undefined) throw held('Missing claim for an existing ticket.');
  return window.add(key,async role=>{
    await writeFile(claim,JSON.stringify({digest,role}),{flag:'wx',mode:0o600});
    let handle;
    try { handle = await send(role); }
    catch (error) {
      if (error.code==='FLEX_UNSENT') { await unlink(claim); throw error.cause; }
      if (error.status===429 && (isBillingLimitError(error) || error.code==='rate_limit_exceeded')) {
        await unlink(claim);
      }
      throw error;
    }
    if (!verifiedRead(handle.completedResult.usage,requiredCachedTokens,role==='seed')) {
      throw Object.assign(held('Cache verification failed.'),{code:'PROMPT_CACHE_'+role.toUpperCase()+'_MISS'});
    }
    // A non-repairable decision failure must hold the window before it refills.
    try { verifyDecisions(handle,false); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    const id = handle.batchId;
    const line = await readFile(path.join(dirs.results,id+'.jsonl'),'utf8');
    await replace(claim,{digest,role,id,result:sha256(line)});
    return handle;
  });
}
