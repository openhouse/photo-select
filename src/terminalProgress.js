// Keep the cursor on the first progress line between writes. A log or resize
// can then erase our frame without ever rewinding over the user's scrollback.
export function terminalProgress({stream=process.stderr, workers, indent=''}) {
  const bars=new Set();
  let timer, visible=false, closed=false;
  const clear=()=>{
    if (visible) stream.write('\r\x1b[0J');
    visible=false;
  };
  function paint() {
    timer=undefined;
    clear();
    const width=(stream.columns || 0)-1; // Leave room before automatic wrap.
    if (!bars.size || width<1 || !stream.rows || closed) return;
    const lines=[];
    if (stream.rows<workers+2 || width<indent.length+40) {
      const counts=new Map();
      for (const {stage} of bars) counts.set(stage,(counts.get(stage)||0)+1);
      const stages=[...counts].map(([stage,n])=>n+' '+stage);
      lines.push((bars.size+' batches | '+stages.join(' · ')).slice(0,width));
    } else {
      for (const {prefix,value,total,stage} of bars) {
        const label=indent+prefix+' |';
        const size=Math.min(40,Math.max(1,width-label.length-12));
        const done=Math.max(0,Math.min(size,Math.floor(size*value/total)));
        lines.push((label+'▓'.repeat(done)+'░'.repeat(size-done)+'| '+stage).slice(0,width));
      }
    }
    const rewind=lines.length>1 ? '\x1b['+(lines.length-1)+'A' : '';
    stream.write(lines.join('\r\n')+rewind+'\r');
    visible=true;
  }
  function schedule() {
    if (!closed && stream.isTTY && !timer) timer=setTimeout(paint,100);
  }
  if (stream.isTTY) stream.on('resize',schedule);
  return {
    create(total,value,{prefix,stage}) {
      const bar={total,value,prefix,stage,
        update(next,info) {this.value=next;this.stage=info.stage;schedule();},
        stop() {bars.delete(this);schedule();}
      };
      bars.add(bar);
      schedule();
      return bar;
    },
    remove(bar) {bars.delete(bar);schedule();},
    log(text) {
      clear();
      stream.write(text);
      schedule();
    },
    stop() {
      closed=true;
      clearTimeout(timer);
      stream.off('resize',schedule);
      clear();
      bars.clear();
    }
  };
}
