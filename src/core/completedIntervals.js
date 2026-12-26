// Only intervals with matching completion evidence contribute. An uncovered
// second can still contain work whose response has yet to arrive.
export function completedIntervals(intervals, from, to) {
  const events=[];
  let total=0;
  for (const [start,end] of intervals) {
    const a=Math.max(from,start), b=Math.min(to,end);
    if (b<=a) continue;
    total+=b-a;
    events.push([a,1],[b,-1]);
  }
  if (!events.length) return null;
  // Half-open intervals. A handoff at the same instant is not overlap.
  events.sort(([a,x],[b,y])=>a-b || x-y);
  const gaps=[];
  let active=0, peak=0, covered=0, last=events[0][0];
  for (const [time,change] of events) {
    if (active>0) covered+=time-last;
    else if(time>last) gaps.push(time-last);
    active+=change;
    peak=Math.max(active,peak);
    last=time;
  }
  gaps.sort((a,b)=>a-b);
  const n=gaps.length;
  return {
    peakOverlap:peak,coveredSeconds:covered/1000,meanConcurrent:total/(to-from),
    betweenRuns:n,medianGapSeconds:n?(gaps[Math.floor((n-1)/2)]+gaps[Math.floor(n/2)])/2000:null,
    longestGapSeconds:n?gaps[n-1]/1000:null
  };
}
