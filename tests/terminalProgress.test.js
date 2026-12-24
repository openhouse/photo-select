import {afterEach,expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {terminalProgress} from '../src/terminalProgress.js';

afterEach(()=>vi.useRealTimers());
function windowForTest(isTTY=true) {
  vi.useFakeTimers();
  let output='';
  const stream=Object.assign(new EventEmitter(),{rows:8,columns:32,isTTY,write:text=>{output+=text;}});
  const view=terminalProgress({stream,workers:64});
  const bars=Array.from({length:64},(_,i)=>view.create(4,0,{prefix:'Batch '+(i+1),stage:'queued'}));
  return {view,bars,stream,read(){vi.advanceTimersByTime(200);const s=output;output='';return s;}};
}
it('bounds 64 bars on a phone, stays silent when idle and adapts to live resize',()=>{
  const {view,bars,stream,read}=windowForTest();
  expect(read()).toMatch(/64.*queued/);
  vi.advanceTimersByTime(5000);
  expect(read()).toBe('');
  stream.rows=84;
  stream.columns=90;
  stream.emit('resize');
  const frame=read();
  expect(frame.match(/Batch /g)).toHaveLength(64);
  expect(frame.split('\n')).toHaveLength(64);
  stream.rows=6;
  stream.columns=22;
  stream.emit('resize');
  bars[0].update(2,{stage:'request'});
  const compact=read();
  expect(compact).not.toMatch(/\n|\x1b\[\d+A/);
  expect(compact.replace(/\x1b\[[0-9]*[A-Z]|\r/g,'').length).toBeLessThan(22);
  view.remove(bars[0]);
  view.log('first\nsecond\n');
  view.log('last\n');
  view.stop();
  expect(read().replace(/\x1b\[[0-9]*[A-Z]|\r/g,'')).toBe('first\nsecond\nlast\n');
  expect(stream.listenerCount('resize')).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
it('emits only the actual logs when stderr is redirected',()=>{
  const {view,bars,read}=windowForTest(false);
  bars[0].update(2,{stage:'waiting'});
  view.log('first\n');
  view.remove(bars[0]);
  view.log('second\n');
  view.stop();
  expect(read()).toBe('first\nsecond\n');
});
