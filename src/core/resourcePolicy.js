import {check} from './anthropic.js';

export const profiles = {
  interactive: [2,512,1024,2,2],
  balanced: [4,1024,2048,4,2],
  intensive: [8,2048,4096,8,1],
};
export const resourceOptions = ['preparation-memory-mib','image-concurrency','native-threads',
  'prepared-groups','image-cache','image-cache-dir','image-cache-max-gib'];
export function validateResources(v) {
  const p=v['resource-profile'];
  check(!p || Object.hasOwn(profiles,p),'Use --resource-profile interactive, balanced or intensive.');
  if (!p) check(resourceOptions.every(k=>v[k]===undefined),'Specify --resource-profile first.');
  if (p) check((v.schedule??'auto')==='auto' && (v['throughput-policy']??'adaptive')==='adaptive' && !v.replace,
    'Use a resource profile with automatic adaptive selection.');
  for (const [k,min,max] of [['preparation-memory-mib',256,4096],['image-concurrency',1,12],
    ['native-threads',1,12],['prepared-groups',1,16],['image-cache-max-gib',1,2048]]) {
    const x=v[k];
    check(x===undefined||x==='auto'||(/^[1-9]\d*$/.test(x)&&+x>=min&&+x<=max),'Out of range --'+k);
  }
  check(!v['image-cache']||['off','verified'].includes(v['image-cache']),'Use --image-cache off or verified.');
  check(!v['image-cache-dir']||v['image-cache-dir'].startsWith('/'),'Supply an absolute private cache path.');
}
export const MiB=1024**2;
export function resources(profile,options,{memory,cores,workers}) {
  validateResources({...options,'resource-profile':profile});
  const [images,initial,max,depth,native]=profiles[profile];
  const ceiling=Math.max(256,Math.min(max,Math.floor(memory/16/MiB)));
  const threads=Math.min(cores,Number(options['native-threads'])||native);
  return {profile,threads,images:Math.max(1,Math.min(workers,Math.floor(cores/threads),
      Number(options['image-concurrency'])||images)),
    capacity:Math.min(ceiling,Number(options['preparation-memory-mib'])||initial)*MiB,
    ceiling:Math.min(ceiling,Number(options['preparation-memory-mib'])||ceiling)*MiB,
    depth:Math.min(workers,Number(options['prepared-groups'])||depth)};
}

// Only expand on observed reservation contention. Undo an unproductive trial.
export function memoryStep(state,{pressure,blocked,rate,ceiling}) {
  if(pressure)return {capacity:Math.max(256*MiB,Math.floor(state.capacity/2)),rest:2};
  if(state.trial && rate<state.trial.rate*1.05)return {capacity:state.trial.capacity,rest:3};
  if(state.rest)return {capacity:state.capacity,rest:state.rest-1};
  if(blocked&&rate>0&&state.capacity<ceiling)
    return {capacity:Math.min(ceiling,Math.floor(state.capacity*1.5)),trial:{capacity:state.capacity,rate}};
  return {capacity:state.capacity};
}
