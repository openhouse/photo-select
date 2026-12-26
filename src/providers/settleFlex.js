// A reviewed packet supplies the exact set of decisions. No API client, retry,
// ticket mutation or reordering occurs in settlement.
import path from 'node:path';
import {readFile,writeFile,lstat,mkdir,realpath} from 'node:fs/promises';
import {sha256} from '../core/knowledgeLive.js';
import {existing,verifyDecisions,replace} from './openaiQueue.js';
import {responseModelMatches,withFlexLock} from './flexResume.js';
import {additionalSettlements,readPriorHold,checkHistory} from './flexWindow.js';
import {reconcileDecisionFilenames} from '../core/reconcileDecisionFilenames.js';
import {safeId,extractStructured} from './openai-batch.js';
import {verifyArchiveBytes,moveWorkingFile} from '../storage/materialize.js';

function requireValid(ok,why) {
  if (!ok) throw Error('Cannot reconcile Flex. '+why);
}
const stat=async file=>lstat(file,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;});
async function checkText(file,text,apply) {
  const s=await stat(file);
  if (s) requireValid(s.isFile() && s.nlink===1n && await readFile(file,'utf8')===text,'Occupied record.');
  else if (apply) await writeFile(file,text,{flag:'wx',mode:0o600});
}

export function reviewedGroups(packet,held) {
  const remaining=new Set(held), jobs=new Set(), decisions=[],minutes=[];
  for (const g of packet.groups) {
    const {request,response,used,apply,reply}=g;
    requireValid(request && response && !jobs.has(response) && /^[a-f0-9]{64}$/.test(g.evidence) &&
      ['recovered','replacement'].includes(g.kind) && g.model==='gpt-6-luna' &&
      ['max','xhigh'].includes(g.effort),'Unexpected evidence.');
    jobs.add(response);
    requireValid(Array.isArray(reply.minutes) && reply.minutes.length && reply.minutes.every(m=>
      typeof m.speaker==='string' && m.speaker.trim() && typeof m.text==='string' && m.text.trim()),'Incomplete minutes.');
    requireValid(Array.isArray(used) && Array.isArray(apply) && apply.length && new Set(used).size===used.length &&
      used.every(n=>path.basename(n)===n && !['','.','..'].includes(n)),'Invalid group.');
    verifyDecisions({used,completedResult:{raw:JSON.stringify(reply)}},false);
    const chosen=new Set(apply);
    requireValid(chosen.size===apply.length && apply.every(n=>used.includes(n) && remaining.delete(n)),'Duplicate or unexpected decision.');
    const selected=reply.decisions.filter(d=>chosen.has(d.filename));
    decisions.push(...selected);
    // Exclude decisions already filed, or superseded by a reviewed resolution.
    minutes.push([sha256([request,response]),JSON.stringify({...reply,decisions:selected},null,2)]);
  }
  requireValid(!remaining.size && decisions.length===held.size,'Incomplete coverage.');
  return {decisions,minutes};
}

async function checkPhoto(dir,level,{filename:name,decision,reason}) {
  const leaf=sha256(name), src=path.join(dir,name), archive=path.join(level,name);
  const role='_'+decision, dest=path.join(dir,role,name);
  const state=await existing(path.join(level,'.photo-materialization',leaf.slice(0,2),leaf+'.json'));
  const proof=state?.current, original=await stat(src), filed=await stat(dest);
  const same=(s,id)=>s?.isFile() && String(s.dev)===id?.dev && String(s.ino)===id?.ino;
  requireValid(state?.name===name && !state.pending && proof?.role==='level-archive' && proof.sourcePath===src &&
    same(await stat(archive),proof.destination) && Boolean(original)!==Boolean(filed) &&
    same(original||filed,proof.source) && !await stat(path.join(dir,role==='_keep'?'_aside':'_keep',name)),
    'Missing original, changed identity or conflicting destination.');
  await verifyArchiveBytes(original?src:dest,archive,{sha256:proof.sha256});
  const note=reason?.trim(), side=dest.replace(/\.[^.]+$/,'.txt');
  if (note) await checkText(side,note,false);
  return async()=>{
    const move=await moveWorkingFile(src,dest,role);
    requireValid(move.sha256===proof.sha256,'Moved bytes differ.');
    await verifyArchiveBytes(dest,archive,{sha256:proof.sha256});
    if (note) await checkText(side,note,true);
    return [name,decision,move.operationId,move.sha256];
  };
}

// Only a reviewed packet may opt into the narrow camera-clock correction.
// Preserve the raw response and its original dialogue, including any typo.
function verifyLater(packet,reviews) {
  const seen=new Set();
  requireValid(packet.groups.length>0,'Empty review.');
  for (const g of packet.groups) {
    const entry=reviews.get(g.request), raw=g.raw;
    requireValid(entry && !seen.has(g.request) && entry.digest===g.requestDigest && entry.model===g.model && entry.effort===g.effort &&
      sha256(entry.labels)===sha256(g.used) && sha256(g.used)===sha256(g.apply) &&
      raw?.id===g.response && /^resp_[A-Za-z0-9_-]+$/.test(raw.id) && raw.status==='completed' &&
      responseModelMatches(raw.model,g.model) && (!raw.reasoning?.effort || raw.reasoning.effort===g.effort) &&
      raw.service_tier==='flex' && sha256(raw)===g.evidence &&
      (g.kind==='recovered' ? typeof entry.result==='object' && sha256(entry.result)===g.evidence :
        g.kind==='replacement' && entry.result==='520'),'Changed request or response.');
    if (g.kind==='replacement') {
      const {claim,receipt,text}=g.replacement??{};
      requireValid(claim?.custom_id===g.request && claim.digest===entry.digest &&
        /^[0-9a-f]{64}$/.test(claim.approval) && receipt?.approval===claim.approval &&
        receipt.claimHash===sha256(claim) && receipt.id===raw.id && receipt.status===200 &&
        typeof text==='string' && receipt.responseHash===sha256(text) &&
        sha256(JSON.parse(text))===g.evidence,'Invalid replacement receipt.');
    }
    seen.add(g.request);
    const text=extractStructured(raw,{customId:g.request}).text;
    const {reply,repairs}=reconcileDecisionFilenames(text,g.used,{repairCameraTime:g.kind==='recovered'});
    requireValid(sha256(JSON.parse(reply))===sha256(g.reply) &&
      sha256(repairs)===sha256(g.repairs??[]),'Changed decision or undisclosed correction.');
  }
}

export async function settle({packet,expected,apply=false,progress=()=>{}}) {
  const {level}=packet, dir=path.dirname(level), root=path.join(level,'.batch');
  const later=packet.version===2;
  requireValid((packet.version===1 || later) && sha256(packet)===expected && await realpath(root)===root,'Changed packet or level.');
  return withFlexLock(level,async()=>{
    const order=await existing(path.join(root,'queued-order-v1.json'));
    const prior=await readPriorHold(level);
    requireValid(order?.flex && sha256(order)===packet.order && (prior?.digest??null)===packet.prior &&
      (later ? !prior?.names.size : Boolean(prior)),'Order or hold changed.');
    const previous=await additionalSettlements(level,order,prior,expected);
    if(prior?.closed) previous.push(prior.closed);
    const filed=new Set(previous.flatMap(s=>s.moves.map(([n])=>n)));
    const queue=order.queue.filter(f=>!filed.has(path.basename(f)));
    const reviews=new Map();
    const interrupted=await checkHistory(level,queue,order,prior,safeId,reviews,expected);
    const done=previous.find(s=>s.packet===expected);
    if(done) return {applied:true,count:done.moves.length};
    requireValid(later || !prior.closed,'Another settlement exists.');
    if(later) {
      verifyLater(packet,reviews);
      const chosen=new Set(packet.groups.flatMap(g=>g.apply));
      for(const file of interrupted) if(!chosen.has(path.basename(file))) interrupted.delete(file);
    } else {
      // The legacy packet can only cover the no-outcome claims it originally supported.
      const next=new Set([...reviews.values()].filter(r=>r.result!=='unknown').flatMap(r=>r.labels));
      for(const file of interrupted) if(next.has(path.basename(file))) interrupted.delete(file);
    }
    const claims=[];
    for (let i=0;i<order.queue.length;i+=order.batchSize) {
      if (!interrupted.has(order.queue[i])) continue;
      const file='flex-v1-'+sha256([order.queue.slice(i,i+order.batchSize),false])+'.json';
      claims.push([file,sha256(await existing(path.join(root,'tickets',file)))]);
    }
    const held=new Set([...(prior?.names??[]),...Array.from(interrupted,n=>path.basename(n))]);
    const {decisions,minutes}=reviewedGroups(packet,held);
    for (const role of ['_keep','_aside']) {
      const folder=path.join(dir,role);
      if (await stat(folder)) requireValid(await realpath(folder)===folder,'Linked output directory.');
    }
    const actions=[];
    for (let i=0;i<decisions.length;i+=4) {
      actions.push(...await Promise.all(decisions.slice(i,i+4).map(d=>checkPhoto(dir,level,d))));
      if (actions.length%100===0) progress('Checked',actions.length);
    }
    for (const [id,text] of minutes) await checkText(path.join(dir,'minutes-'+id+'.json'),text,false);
    if (apply) {
      const suffix=later?'v2-'+expected+'.json':'v1.json';
      const journal=path.join(root,'flex-review-'+suffix);
      await checkText(journal,JSON.stringify(packet),true);
      for (const role of ['_keep','_aside']) await mkdir(path.join(dir,role),{recursive:true});
      for (const [id,text] of minutes) await checkText(path.join(dir,'minutes-'+id+'.json'),text,true);
      const moves=[];
      for (const action of actions) {
        moves.push(await action());
        if (moves.length%100===0) progress('Filed',moves.length);
      }
      const record={version:packet.version,packet:expected,order:packet.order,prior:packet.prior,claims,moves};
      await replace(path.join(root,'flex-settled-'+suffix),{record,digest:sha256(record)});
    }
    return {applied:apply,count:held.size};
  });
}
