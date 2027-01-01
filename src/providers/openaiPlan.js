import {mkdir,readFile,writeFile,rename,unlink,readdir} from 'node:fs/promises';
import path from 'node:path';
import {sha256} from '../core/knowledgeLive.js';
import {chargeUnits,planWave} from '../core/openaiProfiles.js';

async function read(file) {
  try { return JSON.parse(await readFile(file,'utf8')); }
  catch(e) { if(e.code!=='ENOENT') throw e; }
}

const fileFor=dir=>path.join(dir,'_level-001','.batch','shared-v1.json');
export async function checkPlanRoot(dir,enabled) {
  const file=fileFor(dir);
  const saved=await read(file);
  if(saved!==undefined && !enabled) throw Error('Resume with the original OpenAI budget.');
  if(enabled && saved===undefined) {
    const names=await readdir(path.dirname(file)).catch(e=>{if(e.code!=='ENOENT')throw e;return [];});
    if(names.length) throw Error('Existing work detected. Start the shared planner in a fresh selection.');
  }
}

// Serialize only local accounting. An interrupted transaction or outstanding
// reservation blocks new work. Recovery can still read an acknowledged job.
export async function openPlan(options,model) {
  const file=fileFor(options.dir);
  const plan=args=>planWave({...options,model,now:Date.now(),...args});
  const {transport,profile,cap,reserve}=plan({remaining:0});
  const identity=sha256([model,transport,profile,cap,reserve]);
  await mkdir(path.dirname(file),{recursive:true});
  async function transaction(update) {
    const tmp=file+'.lock';
    await writeFile(tmp,'',{flag:'wx',mode:0o600});
    try {
      const prior=await read(file);
      const data=prior===undefined?{identity,model,transport,profile,cap,reserve,receipts:{},spent:0}:prior;
      if(data?.identity!==identity || !Number.isSafeInteger(data.spent) || data.spent<0 ||
          data.spent!==Object.values(data.receipts).reduce((n,r)=>n+r.units,0))
        throw Error('Changed model, budget or incomplete run record. Reconcile the original selection.');
      update(data);
      await writeFile(tmp,JSON.stringify(data));
      await rename(tmp,file);
      return data;
    } catch(e) {await unlink(tmp);throw e;}
  }
  let state=await transaction(()=>{});
  return {
    transport,
    next:args=>plan({...args,spent:state.spent}),
    async reserve(rows) {
      state=await transaction(data=>{
        if(data.hold || Object.values(data.receipts).some(r=>r.pending))
          throw Error('Unresolved OpenAI charges or held work. Reconcile before continuing.');
        for(const row of rows) {
          if(data.receipts[row.digest] || data.spent+reserve>cap) throw Error('Duplicate request or insufficient budget.');
          data.receipts[row.digest]={pending:true,units:reserve};
          data.spent+=reserve;
        }
      });
    },
    async settle(rows,handles) {
      state=await transaction(data=>{
        for(const row of rows) {
          const handle=handles.find(h=>h.customId===row.customId);
          const units=chargeUnits(model,handle.completedResult.usage);
          const id=handle.cacheReceipt.id;
          const entry=data.receipts[row.digest];
          const reused=Object.entries(data.receipts).some(([digest,r])=>r.id===id && digest!==row.digest);
          if(!entry || typeof id!=='string' || !id.trim() || reused || units>reserve || (!entry.pending && (entry.id!==id || entry.units!==units)))
            throw Error('Changed or unreserved receipt. Reconcile the original charge.');
          data.spent+=units-entry.units;
          data.receipts[row.digest]={id,units};
        }
      });
    },
    async hold(code) { await transaction(data=>{data.hold=code;}); },
  };
}

// Flex has no Batch retrieval ID. Save each response before acknowledging
// the local group. An uncertain create is never replayed on restart.
export async function submitFlex(rows,save,client) {
  const batchId='flex-'+sha256(rows.map(row=>row.digest));
  const calls=await Promise.allSettled(rows.map(async row=>{
    const response=await client.responses.create(row.responsesRequest.body,{maxRetries:0,timeout:900000});
    const entry={custom_id:row.customId,response:{status_code:200,body:response}};
    const line=JSON.stringify(entry)+'\n';
    await writeFile(path.join(row.dirs.results,batchId+'-'+row.digest+'.row'),line,{flag:'wx',mode:0o600});
    return line;
  }));
  const failed=calls.find(r=>r.status==='rejected');
  if(failed) throw failed.reason;
  await writeFile(path.join(rows[0].dirs.results,batchId+'.jsonl'),calls.map(r=>r.value).join(''),{flag:'wx',mode:0o600});
  await save(batchId);
  return [{batchId}];
}
