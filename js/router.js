// 経路探索。状態は「ノード」ではなく「有向の道の区間」。
// こうすると右左折禁止・右左折の負担・大通り横断を正しく扱える。
import { snap, edgeKey, edgeFromKey } from './graph.js';

export const angleDiff = (a, b) => ((b - a + 540) % 360) - 180;

/** 避ける強さ(0〜1)から、格ごとの倍率と交差点の負担(m換算)を決める */
export function profile(mode, avoid) {
  const a = Math.min(1, Math.max(0, avoid));
  const p = Math.min(1, a * 2);                        // 0 のときは負担ゼロ=純粋な最短距離
  const car = mode === 'car';
  return {
    a,
    cls: [1, 1 + 1.2 * a, 1 + 4 * a, 1 + 6 * a, 1 + 8 * a],
    left: (car ? 15 : 10) * p, right: (car ? 35 : 25) * p,
    signal: (car ? 60 : 40) * p,
    // 信号なしで大きい道を横断/右折進入/左折進入/右折退出
    bare: [null, { cross: 30 * p, right: 60 * p, left: 10 * p, exit: 20 * p }, { cross: 120 * p, right: 200 * p, left: 40 * p, exit: 80 * p }],
    uturn: 80,
  };
}

/** e から f へ進めるか */
export function canTurn(g, e, f) {
  const n = g.to[e];
  if (f === g.mate[e]) return g.blocked[n] === 1 || onlyBack(g, e);   // Uターンは行き止まりだけ
  if (g.blocked[n]) return false;
  const r = g.turns.get(g.ways[g.way[e]].id + '|' + n);
  if (!r) return true;
  const w = g.ways[g.way[f]].id;
  return !(r.only && !r.only.has(w)) && !r.no.has(w);
}
function onlyBack(g, e) {
  const n = g.to[e];
  return g.head[n + 1] - g.head[n] === 1;
}

/** 交差点での右左折・大通りとの関わり */
export function crossing(g, e, f) {
  const n = g.to[e];
  if (g.deg[n] < 3) return null;
  const ang = angleDiff(g.brg[e], g.brg[f]);
  const ci = g.ways[g.way[e]].cls, co = g.ways[g.way[f]].cls, m = g.main[n];
  let big = null;
  if (m >= 1 && g.signal[n] < 0) {
    if (ci < m && co < m) big = 'cross';
    else if (ci < m && co === m) big = ang > 20 ? 'right' : 'left';
    else if (ci === m && co < m && ang > 45) big = 'exit';
  }
  return { ang, big, level: Math.min(m, 2) };
}

function turnCost(g, p, e, f) {
  if (f === g.mate[e]) return p.uturn;
  let c = 0;
  const x = crossing(g, e, f);
  if (x) {
    if (x.ang > 45) c += p.right; else if (x.ang < -45) c += p.left;
    if (x.big) c += p.bare[x.level][x.big];
  }
  return c;
}
/** 区間を走るコスト(m換算)。信号は、そのまとまりに入るときに1回だけ数える */
const edgeCost = (g, p, e) => { const w = g.ways[g.way[e]]; return g.len[e] * p.cls[w.cls] * w.factor; };
const signalCost = (g, p, e) => { const s = g.signal[g.to[e]]; return s >= 0 && s !== g.signal[g.from[e]] ? p.signal : 0; };

class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(k, v) {
    const K = this.k, V = this.v; let i = K.length; K.push(k); V.push(v);
    while (i) { const q = (i - 1) >> 1; if (K[q] <= k) break; K[i] = K[q]; V[i] = V[q]; i = q; }
    K[i] = k; V[i] = v;
  }
  pop() {
    const K = this.k, V = this.v, top = [K[0], V[0]], k = K.pop(), v = V.pop(), n = K.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= k) break; K[i] = K[c]; V[i] = V[c]; i = c; }
      K[i] = k; V[i] = v;
    }
    return top;
  }
}

/** 地点 → 有向区間の候補 [{e, t, c}] */
const NEAR = 5, WIDE = 40;   // 最寄りの道だけを使う。つながらないときだけ、周囲の別の道も候補にする
function states(g, pt, { heading, spread = WIDE } = {}) {
  const res = [];
  for (const s of snap(g, pt.lat, pt.lon, { spread })) {
    const c = s.d * 4;
    const add = (e, t) => {
      const against = heading != null && Math.abs(angleDiff(heading, g.brg[e])) > 100;
      res.push({ e, t, c: c + (against ? 300 : 0) });
    };
    add(s.e, s.t);
    if (g.mate[s.e] !== -1) add(g.mate[s.e], 1 - s.t);
  }
  return res;
}

/** 1区間の A*。戻り値 {steps:[{e,t0,t1}], cost} または null */
export function searchLeg(g, p, starts, goalPt, spread = WIDE) {
  const goals = new Map();
  let gr = 0;
  const [gx, gy] = g.proj.xy(goalPt.lat, goalPt.lon);
  for (const s of states(g, goalPt, { spread })) {
    goals.set(s.e, s);
    const a = g.from[s.e], b = g.to[s.e];
    gr = Math.max(gr, Math.hypot(g.x[a] + s.t * (g.x[b] - g.x[a]) - gx, g.y[a] + s.t * (g.y[b] - g.y[a]) - gy));
  }
  if (!goals.size || !starts.length) return null;
  const h = (n) => Math.max(0, Math.hypot(g.x[n] - gx, g.y[n] - gy) - gr);
  const G = new Float64Array(g.E).fill(Infinity), par = new Int32Array(g.E).fill(-1), done = new Uint8Array(g.E), startT = new Map();
  const q = new Heap();
  let best = Infinity, bestGoal = -1, bestPar = -1, direct = null;
  for (const s of starts) {
    const c = edgeCost(g, p, s.e), goal = goals.get(s.e);
    if (goal && goal.t >= s.t) {
      const tot = s.c + (goal.t - s.t) * c + goal.c;
      if (tot < best) { best = tot; bestGoal = s.e; direct = s; }
    }
    const v = s.c + (1 - s.t) * c + signalCost(g, p, s.e);
    if (v < G[s.e]) { G[s.e] = v; startT.set(s.e, s.t); q.push(v + h(g.to[s.e]), s.e); }
  }
  let expanded = 0;
  while (q.size) {
    const [f, e] = q.pop();
    if (f >= best) break;
    if (done[e]) continue;
    done[e] = 1; expanded++;
    const n = g.to[e];
    for (let i = g.head[n]; i < g.head[n + 1]; i++) {
      const o = g.out[i];
      if (!canTurn(g, e, o)) continue;
      const base = G[e] + turnCost(g, p, e, o), c = edgeCost(g, p, o);
      const goal = goals.get(o);
      if (goal) {
        const tot = base + goal.t * c + goal.c;
        if (tot < best) { best = tot; bestGoal = o; bestPar = e; direct = null; }
      }
      const v = base + c + signalCost(g, p, o);
      if (v < G[o]) { G[o] = v; par[o] = e; startT.delete(o); q.push(v + h(g.to[o]), o); }
    }
  }
  if (bestGoal < 0) return null;
  const gt = goals.get(bestGoal).t;
  if (direct) return { steps: [{ e: bestGoal, t0: direct.t, t1: gt }], cost: best, expanded };
  const steps = [{ e: bestGoal, t0: 0, t1: gt }];
  for (let e = bestPar; e !== -1; e = par[e]) steps.push({ e, t0: startT.get(e) ?? 0, t1: 1 });
  return { steps: steps.reverse(), cost: best, expanded };
}

/**
 * points: [出発, ...経由, 目的]
 * lock: { steps:[[edgeKey, t0, t1]], legEnds:[index] } … 分岐で選んだ所までの確定区間
 */
export function route(g, { points, avoid, lock, heading }) {
  const p = profile(g.mode, avoid);
  let steps = [], legEnds = [], starts, i = 1;
  if (lock?.steps?.length) {
    steps = lock.steps.map(([k, t0, t1]) => ({ e: edgeFromKey(g, k), t0, t1 }));
    const ok = steps.every((s, j) => {
      if (s.e < 0) return false;
      const q = steps[j - 1];
      return !q || (q.e === s.e && q.t1 === s.t0) || (g.to[q.e] === g.from[s.e] && canTurn(g, q.e, s.e));
    });
    if (!ok) return { error: 'lock' };                 // 道路データや設定が変わり、確定区間がもう通れない
    legEnds = lock.legEnds.slice();
    i = 1 + legEnds.length;
    starts = [{ e: steps[steps.length - 1].e, t: 1, c: 0 }];
  } else {
    starts = states(g, points[0], { heading, spread: heading == null ? NEAR : 15 });
    if (!starts.length) return { error: 'start' };
  }
  for (; i < points.length; i++) {
    let leg = searchLeg(g, p, starts, points[i], NEAR) || searchLeg(g, p, starts, points[i]);
    if (!leg && !steps.length) leg = searchLeg(g, p, states(g, points[0], { heading }), points[i]);
    if (!leg) return { error: snap(g, points[i].lat, points[i].lon).length ? 'unreachable' : 'goal', at: i };
    steps.push(...leg.steps);
    legEnds.push(steps.length - 1);
    const last = steps[steps.length - 1];
    starts = [{ e: last.e, t: last.t1, c: 0 }];
  }
  return { steps, legEnds };
}

/** 交差点 n(steps[i] の終点)で選べる、今のルート以外の道 */
export function branches(g, steps, i) {
  const e = steps[i].e, next = steps[i + 1]?.e, n = g.to[e], res = [];
  for (let k = g.head[n]; k < g.head[n + 1]; k++) {
    const f = g.out[k];
    if (f === next || f === g.mate[e] || !canTurn(g, e, f)) continue;
    const chain = [f]; let d = g.len[f], c = f;
    while (g.deg[g.to[c]] < 3 && d < 250) {            // 次の交差点まで伸ばす
      const m = g.to[c]; let nx = -1;
      for (let j = g.head[m]; j < g.head[m + 1]; j++) if (g.out[j] !== g.mate[c] && canTurn(g, c, g.out[j])) nx = g.out[j];
      if (nx < 0 || chain.includes(nx)) break;
      chain.push(nx); d += g.len[nx]; c = nx;
    }
    const w = g.ways[g.way[f]];
    res.push({ keys: chain.map((q) => edgeKey(g, q)), ang: angleDiff(g.brg[e], g.brg[f]), name: w.name, cls: w.cls, coords: [ll(g, n), ...chain.map((q) => ll(g, g.to[q]))] });
  }
  return res;
}
export const ll = (g, n) => { const [a, b] = g.proj.ll(g.x[n], g.y[n]); return [b, a]; };
