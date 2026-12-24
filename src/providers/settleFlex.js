// A reviewed packet supplies the exact set of decisions. No API client, retry,
// ticket mutation or reordering occurs in settlement.
import path from 'node:path';
import {readFile,writeFile,lstat,mkdir,realpath} from 'node:fs/promises';
import {sha256} from '../core/knowledgeLive.js';
import {existing,verifyDecisions,replace} from './openaiQueue.js';
import {withFlexLock} from './flexResume.js';
import {readPriorHold,checkHistory} from './flexWindow.js';
import {safeId} from './openai-batch.js';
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

export async function settle({packet,expected,apply=false,progress=()=>{}}) {
  const {level}=packet, dir=path.dirname(level), root=path.join(level,'.batch');
  requireValid(packet.version===1 && sha256(packet)===expected && await realpath(root)===root,'Changed packet or level.');
  return withFlexLock(level,async()=>{
    const order=await existing(path.join(root,'queued-order-v1.json'));
    const prior=await readPriorHold(level);
    requireValid(order?.flex && sha256(order)===packet.order && prior?.digest===packet.prior,'Order or hold changed.');
    if(prior.closed) {
      requireValid(prior.closed.packet===expected,'Another settlement exists.');
      await checkHistory(level,[],order,prior,safeId);
      return {applied:true,count:prior.closed.moves.length};
    }
    const interrupted=await checkHistory(level,order.queue,order,prior,safeId);
    const claims=[];
    for (let i=0;i<order.queue.length;i+=order.batchSize) {
      if (!interrupted.has(order.queue[i])) continue;
      const file='flex-v1-'+sha256([order.queue.slice(i,i+order.batchSize),false])+'.json';
      claims.push([file,sha256(await existing(path.join(root,'tickets',file)))]);
    }
    const held=new Set([...prior.names,...Array.from(interrupted,n=>path.basename(n))]);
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
      const journal=path.join(root,'flex-review-v1.json');
      await checkText(journal,JSON.stringify(packet),true);
      for (const role of ['_keep','_aside']) await mkdir(path.join(dir,role),{recursive:true});
      for (const [id,text] of minutes) await checkText(path.join(dir,'minutes-'+id+'.json'),text,true);
      const moves=[];
      for (const action of actions) {
        moves.push(await action());
        if (moves.length%100===0) progress('Filed',moves.length);
      }
      const record={version:1,packet:expected,order:packet.order,prior:packet.prior,claims,moves};
      await replace(path.join(root,'flex-settled-v1.json'),{record,digest:sha256(record)});
    }
    return {applied:apply,count:held.size};
  });
}
