// Additional soft limit below the existing hard gates. Only verified reader
// calls restore capacity. A rejection here follows ordinary drain/backoff.
export class ServiceHealth {
  recent=[];
  consecutive=0;
  lastCut=-Infinity;
  lastFault=-Infinity;
  successes=[];
  wave=0;
  limit=null;
  push(ok) {
    this.recent.push(ok);
    if(this.recent.length>100)this.recent.shift();
  }
  constructor(saved) {
    if(saved){
      this.recent=[...saved.recent];
      this.successes=[...saved.successes];
      this.lastFault=saved.lastFault??-Infinity;
      this.lastCut=saved.lastCut??-Infinity;
      this.consecutive=saved.consecutive;
      this.limit=saved.limit;
      this.peak=saved.peak;
    }
  }
  snapshot(){
    return {recent:[...this.recent],successes:[...this.successes],consecutive:this.consecutive,
      lastFault:Number.isFinite(this.lastFault)?this.lastFault:null,
      lastCut:Number.isFinite(this.lastCut)?this.lastCut:null,limit:this.limit,peak:this.peak??0};
  }
  ok(time, active) {
    this.push(true);
    this.consecutive=0;
    this.successes.push(time);
    if(this.successes.length>2)this.successes.shift();
    if(!this.limit || active<this.limit/2 || time-this.lastFault<60000 || ++this.wave<8)return;
    this.wave=0;
    this.limit=Math.min(this.peak,this.limit+Math.max(1,Math.ceil(this.limit/4)));
    if(this.limit>=this.peak)this.limit=null;
  }
  failure(time,phase,error,active) {
    const clustered=time-this.lastFault<60000;
    this.lastFault=time;
    this.wave=0;
    this.push(false);
    this.consecutive++;
    const rate=this.recent.length>=20 ? this.recent.filter(x=>!x).length/this.recent.length : 0;
    if(!['reader','cold'].includes(phase) || error.status===429 || error.throttle ||
       error.retryAfter!=null || error.retryAfterMs!=null || this.consecutive>=5 ||
       rate>=.15 || this.successes.length<2 || time<this.successes[1] ||
       time-this.successes[0]>300000 || active<2) return false;
    if((clustered||rate>=.05) && time-this.lastCut>=60000) {
      this.lastCut=time;
      this.peak=Math.max(active,this.peak??0);
      this.limit=Math.max(1,Math.floor(Math.min(active,this.limit??active)*(rate>=.05 ? .5 : .75)));
    }
    return true;
  }
}
