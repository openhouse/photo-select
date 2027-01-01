// A trial changes only local image work. The HTTP pool keeps its own limits.
export function preparationStep(state, w) {
  const max = Math.max(1, Math.min(32, w.workers));
  const limit = Math.min(state.limit, max);
  if (w.pressure || w.filled) return { limit: Math.max(1, Math.floor(limit/2)) };
  if (w.elapsed < 60000) return { ...state, limit };
  if (state.trial) {
    if (w.rate < state.trial.rate*1.05)
      return { limit: Math.min(max,state.trial.limit), rest: 3 };
    return { limit };
  }
  if (state.rest) return {limit,rest:state.rest-1};
  if (!w.starved || !w.rate || limit===max) return {limit};
  if (!state.baseline) return {limit,baseline:w.rate};
  return {limit:Math.min(max,limit+Math.ceil(limit/2)),trial:{limit,rate:Math.min(w.rate,state.baseline)}};
}

export function targetDepth(workers, perSecond, p95ms) {
  return Math.min(workers,16,perSecond>0?Math.max(1,Math.ceil(perSecond*Math.max(15,p95ms/1000))):4);
}
