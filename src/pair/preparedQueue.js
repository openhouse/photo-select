// Only immutable, speculative results. A reservation here is local RAM.
const sizeOf = pair => Buffer.byteLength(JSON.stringify(pair.luna.request)) +
  Buffer.byteLength(JSON.stringify(pair.meta.request));
export class PreparedQueue {
  bytes=0;
  dropped=0;
  ready=new Map();
  pending=new Map();
  closed=false;
  constructor(target,capacity=256*1024*1024){
    this.target=target;
    this.capacity=capacity;
  }
  has(id){return this.pending.has(id)||this.ready.has(id)}
  stage(id,bytes,create){
    if(this.closed||this.has(id)||!Number.isSafeInteger(bytes)||bytes<1||
      this.pending.size+this.ready.size>=this.target||this.bytes+bytes>this.capacity)return false;
    this.bytes+=bytes;
    const op=Promise.resolve().then(create).then(value=>{
      if(!value||this.closed||this.pending.get(id)!==op)return;
      const actual=sizeOf(value);
      if(actual>bytes||this.ready.size>=this.target){this.dropped++;return;}
      this.ready.set(id,{value,bytes:actual});
      this.bytes+=actual;
    }).catch(()=>{this.dropped++}).finally(()=>{
      this.bytes-=bytes;
      this.pending.delete(id);
    });
    this.pending.set(id,op);
    return true;
  }
  async take(id){
    if(this.pending.has(id))await this.pending.get(id);
    const hit=this.ready.get(id);
    if(!hit)return;
    this.ready.delete(id);
    this.bytes-=hit.bytes;
    return hit.value;
  }
  trim(target){
    this.target=target;
    while(this.ready.size>target){
      const id=this.ready.keys().next().value;
      this.bytes-=this.ready.get(id).bytes;
      this.ready.delete(id);this.dropped++;
    }
  }
  async close(){
    this.closed=true;
    this.trim(0);
    await Promise.all(this.pending.values());
  }
}

export function reservePreparation(group,items,contextBytes,config){
  const rawSizes=[];
  let raw=0,images=0;
  for(const id of group.ids){
    const item=items.get(id);
    const size=Number(item?.stamp?.split(':')[2]);
    // Deferred rendering has no JPEG size yet. Leave room for only this
    // foreground preparation until the real size is pinned by checkGroup.
    if(!Number.isSafeInteger(size)||size<0||!Number.isSafeInteger(item?.preparedBytes)||
       item.preparedBytes<1)return (config?.ceiling??256*1024*1024)+1;
    raw=Math.max(raw,size);
    if(config)rawSizes.push(size);
    images+=item.preparedBytes;
  }
  // Peak original, JPEGs, two base64 JSON representations and text copies.
  if(config) {
    // Allow concurrent input buffers, native scratch and output pixels in addition
    // to serialized representations. RSS and event lag still gate native pressure.
    raw=rawSizes.sort((a,b)=>b-a).slice(0,config.images).reduce((s,x)=>s+x,0);
    raw+=Math.min(config.images,rawSizes.length)*24*1024**2;
  }
  return raw + 8*images + 6*contextBytes + 512*1024;
}
