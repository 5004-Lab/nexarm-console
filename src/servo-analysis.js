// One row per controller feedback frame, independent of the browser poll rate.
export const phases = { idle:'静止监测', start:'准备', rise:'加速', cruise:'匀速', fall:'减速',
  hold:'保持', limited:'跟随限速', settle:'停稳中', correct:'到位修正', policy:'连续控制' };

export function ingest(history, packet) {
  for (const [t, pos, cmd, goal, phase, sent, speed] of packet || []) {
    const prev = history.at(-1);
    if (!Number.isFinite(t) || !Array.isArray(pos) || pos.length !== 6 || (prev && t <= prev.t)) continue;
    const dt = prev ? t-prev.t : 0;
    const gap = dt > .28;
    const velocity = pos.map((p,i) => dt > .004 && !gap ? (p-prev.pos[i])/dt : null);
    const error = pos.map((p,i) => cmd ? cmd[i]-p : null);
    history.push({t,pos,cmd,goal,phase,sent,speed,dt,gap,velocity,error});
  }
  const cutoff = history.at(-1)?.t - 60;
  while (history[0]?.t < cutoff || history.length > 1800) history.shift();
}

// Ignore two-count quantisation and commanded reversals. Mark feedback gaps separately.
export function diagnose(data, i) {
  let turns = [], direction = 0, commanded = 0, anchor, start, previous, lastEvent = -Infinity;
  let suspected = 0, pauses = 0, tracking = false, paused = false, peak = 0;
  let kind = '', events = [];
  for (const r of data) {
    if (!previous || r.gap) {
      turns = []; direction = commanded = 0;
      previous = anchor = r; start = null; paused = false;
      continue;
    }
    const p = r.pos[i], diff = p - anchor.pos[i];
    const change = r.cmd && previous.cmd ? r.cmd[i]-previous.cmd[i] : 0;
    const moving = ['rise','cruise','fall','limited','policy'].includes(r.phase);
    const sign = Math.sign(change);
    if (Math.abs(change) > 2) {
      if (commanded && commanded !== sign) { turns = []; direction = 0; anchor = r; }
      commanded = sign;
    }
    if (Math.abs(diff) > 2 && anchor !== r) {
      if (direction && direction !== Math.sign(diff)) turns.push(r.t);
      direction = Math.sign(diff);
      anchor = r;
      tracking = true;
      start = null; paused = false;
    } else if (direction && Math.sign(diff) === direction) anchor = r;
    turns = turns.filter(t => r.t-t <= .85);
    if (turns.length >= 3 && r.t-lastEvent > .8) {
      suspected++; kind = '疑似抖动'; lastEvent = r.t; turns = [];
      events.push([r.t, p, kind]);
    }
    if (moving && r.error[i] != null) {
      peak = Math.max(peak, Math.abs(r.error[i]));
      if (Math.abs(r.error[i]) >= 12 && r.phase !== 'fall') {
        start ??= r;
        if (!paused && r.t-start.t >= .34 && Math.abs(p-start.pos[i]) <= 2) {
          pauses++; kind = '跟随停顿'; lastEvent = r.t; paused = true;
          events.push([r.t, p, kind]);
        }
      } else { start = null; paused = false; }
    } else { start = null; paused = false; }
    previous = r;
  }
  return {kind, suspected, pauses, peak, events, tracking};
}
