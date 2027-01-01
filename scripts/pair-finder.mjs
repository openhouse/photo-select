// No dotenv, paid launcher or writer lock on the source. Follow saved votes only.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { openTree } from '../src/finder/tree.js';

const usage = 'pair finder --workspace PATH --output SIBLING [--follow] [--copy]';
const stop = new AbortController();
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>stop.abort());

async function main() {
  const { values } = parseArgs({options:{
    workspace:{type:'string'},output:{type:'string'},follow:{type:'boolean'},
    copy:{type:'boolean'},help:{type:'boolean'}
  }});
  if (values.help) return console.log(usage);
  if (!values.workspace || !values.output) throw Error(usage);
  const {openReader}=await import('../src/finder/reader.js');
  const reader=openReader(path.resolve(values.workspace));
  const tree=await openTree({plan:reader.plan,id:reader.id,output:path.resolve(values.output),copy:values.copy});
  let last=0;
  const progress=level=>{
    if(stop.signal.aborted) throw stop.signal.reason;
    if(Date.now()-last<5000) return;
    last=Date.now();
    console.log(new Date().toISOString(),'· filing ·',describe(level));
  };
  try {
    do {
      const {tip,state,levels}=await reader.read();
      const stats=await tree.sync(levels,{progress});
      const summary=[
        'Photo Select · '+new Date().toISOString()+' · '+state,
        ...stats.levels.map(describe),
        'Journal bytes '+tip.bytes+' · new clones '+stats.cloned+' · new copies '+stats.copied
      ];
      tree.report(summary.join('\n')+'\n');
      console.log(summary.join(' · '));
      if(!values.follow || state==='complete' && levels.at(-1)?.seal) break;
      await wait(15000,null,{signal:stop.signal});
    } while(!stop.signal.aborted);
  } finally { await tree.close(); }
}

function describe({level,keep,aside,total,sealed}) {
  return 'Level '+level+' · '+(keep+aside)+' / '+total+' · '+keep+' keep · '+aside+' aside · '+(sealed?'sealed':'provisional');
}

main().catch(error=>{
  if (stop.signal.aborted && error.name==='AbortError') return;
  console.error('Finder view stopped. The selection job is independent.',error.safe ? error.message : error.code || 'Check the workspace, output and flags.',usage);
  process.exitCode=1;
});
