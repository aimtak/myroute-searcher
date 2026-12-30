// 探索結果 → 画面と音声で使う情報、および走行中の現在地追跡。DOM に触らない。
import { crossing, angleDiff } from './router.js';
import { edgeKey } from './graph.js';

const RAD = Math.PI / 180;
const SPEED = { car: [18, 25, 30, 32, 35], bicycle: [13, 14, 15, 15, 15] };  // km/h、所要時間の目安用

export function describe(g, res) {
  const { steps, legEnds } = res;
  const coords = [], cum = [], pt = (e, t) => {
    const a = g.from[e], b = g.to[e];
    const [la, lo] = g.proj.ll(g.x[a] + t * (g.x[b] - g.x[a]), g.y[a] + t * (g.y[b] - g.y[a]));
    return [lo, la];
  };
  let d = 0, time = 0, signals = 0;
  const byCls = [0, 0, 0, 0, 0], man = [], nodes = [], segs = [], timed = [];
  coords.push(pt(steps[0].e, steps[0].t0)); cum.push(0);
  steps.forEach((s, i) => {
    const w = g.ways[g.way[s.e]], l = g.len[s.e] * (s.t1 - s.t0);
    d += l; byCls[w.cls] += l; time += l / (SPEED[g.mode][w.cls] / 3.6);
    coords.push(pt(s.e, s.t1)); cum.push(d);
    const last = segs[segs.length - 1];
    if (last && last.cls === w.cls) last.to = i + 1; else segs.push({ cls: w.cls, from: i, to: i + 1 });
    if (w.timed && timed[timed.length - 1]?.way !== w.id) timed.push({ way: w.id, name: w.name, at: d - l });
    if (legEnds.includes(i) && i !== steps.length - 1) man.push({ at: d, type: 'via', i });
    const nx = steps[i + 1];
    if (!nx || s.t1 < 1) return;
    const n = g.to[s.e], sg = g.signal[n];
    if (sg >= 0 && sg !== g.signal[g.from[s.e]]) { signals++; time += 25; }
    if (g.deg[n] < 3) { if (nx.e === g.mate[s.e]) man.push({ at: d, type: 'uturn', i }); return; }
    const x = crossing(g, s.e, nx.e);
    nodes.push({ i, at: d, c: coords[coords.length - 1], signal: sg >= 0, warn: x.big && x.level === 2 ? x.big : null });
    man.push({ at: d, i, node: n, big: x.big && x.level === 2 ? x.big : null, signal: sg >= 0, name: g.ways[g.way[nx.e]].name });
  });
  // 右左折の角度は、短い区間のぶれを避けるため前後 12m で測る
  const at = (q) => pointAt(coords, cum, q);
  const list = [];
  for (const m of man) {
    if (!m.type) {
      const p = at(m.at), a = at(Math.max(0, m.at - 12)), b = at(Math.min(d, m.at + 12));
      const ang = angleDiff(bearing(a, p), bearing(p, b));
      m.type = Math.abs(ang) > 160 ? 'uturn' : ang > 40 ? 'right' : ang < -40 ? 'left' : null;
      if (!m.type && Math.abs(ang) > 15 && fork(g, steps[m.i].e, steps[m.i + 1].e)) m.type = ang > 0 ? 'slight-right' : 'slight-left';
      if (!m.type && m.big) m.type = 'cross';
      if (!m.type) continue;
    }
    list.push(m);
  }
  list.push({ at: d, type: 'arrive' });
  return {
    coords, cum, distance: d, time, signals, byCls, segs, nodes, timed, maneuvers: list,
    bare: nodes.filter((n) => n.warn).length,
    steps: steps.map((s) => [edgeKey(g, s.e), s.t0, s.t1]), legEnds,
  };
}
/** ほぼ直進できる道がほかにもある(=黙っていると迷う) */
function fork(g, e, f) {
  const n = g.to[e];
  for (let i = g.head[n]; i < g.head[n + 1]; i++) {
    const o = g.out[i];
    if (o !== f && o !== g.mate[e] && Math.abs(angleDiff(g.brg[e], g.brg[o])) < 40) return true;
  }
  return false;
}
export function bearing([lo1, la1], [lo2, la2]) {
  return Math.atan2((lo2 - lo1) * Math.cos(la1 * RAD), la2 - la1) / RAD;
}
export function pointAt(coords, cum, q) {
  let lo = 0, hi = cum.length - 1;
  while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] <= q) lo = m; else hi = m; }
  const L = cum[hi] - cum[lo] || 1, t = Math.min(1, Math.max(0, (q - cum[lo]) / L));
  return [coords[lo][0] + t * (coords[hi][0] - coords[lo][0]), coords[lo][1] + t * (coords[hi][1] - coords[lo][1])];
}

const ACT = {
  left: '左方向です', right: '右方向です', 'slight-left': '斜め左方向です', 'slight-right': '斜め右方向です',
  uturn: '折り返しです', cross: '信号のない大通りを横断します', via: '経由地です', arrive: '目的地です',
};
export const actionText = (m) => ACT[m.type];
export function warnText(m) {
  if (!m.big || m.type === 'cross') return '';
  return m.big === 'exit' ? '信号がありません。対向車に注意してください。' : '信号のない大通りに出ます。注意してください。';
}
export function speak(m, dist, next) {
  const act = ACT[m.type];
  let s = dist === null ? `まもなく、${act}。` : `およそ${dist}メートル先、${act}。`;
  s += warnText(m);
  if (next && next.at - m.at < 60 && next.type !== 'arrive') s += `そのあとすぐ、${ACT[next.type]}。`;
  return s;
}

/** 走行中の現在地追跡。update() に測位結果を渡すと、次に必要な案内を返す */
export class Tracker {
  constructor(r, mode) {
    this.r = r; this.along = 0; this.started = false; this.off = 0; this.said = new Map();
    this.stages = mode === 'car' ? [300, 100, 35] : [100, 25];
    const [lo, la] = r.coords[0];
    this.k = [111195 * Math.cos(la * RAD), 111195]; this.o = [lo, la];
    this.xy = r.coords.map((c) => this.p(c));
  }
  p([lo, la]) { return [(lo - this.o[0]) * this.k[0], (la - this.o[1]) * this.k[1]]; }
  match(lon, lat, heading) {
    const [x, y] = this.p([lon, lat]), { cum } = this.r;
    const lo = this.started ? this.along - 40 : 0, hi = this.started ? this.along + 250 : Infinity;
    let best = null;
    for (let i = 0; i < cum.length - 1; i++) {
      if (cum[i + 1] < lo || cum[i] > hi) continue;
      const a = this.xy[i], b = this.xy[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / L2));
      const d = Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y), at = cum[i] + t * (cum[i + 1] - cum[i]);
      const brg = Math.atan2(dx, dy) / RAD;
      let sc = d + Math.abs(at - this.along) * 0.02;    // 並走する区間へ飛ばないよう、連続性を少し優先
      if (heading != null && Math.abs(angleDiff(heading, brg)) > 100) sc += 25;
      if (!best || sc < best.sc) best = { d, at, sc, brg };
    }
    return best;
  }
  update({ lon, lat, acc = 10, heading = null }) {
    const m = this.match(lon, lat, heading), out = { say: [], off: false, arrived: false };
    const limit = Math.min(60, Math.max(30, acc * 1.2));
    if (!m || m.d > limit) {
      this.off++;
      out.off = this.off >= 3;                          // 測位の一時的な飛びでは再検索しない
      return { ...out, along: this.along, next: this.next(), dist: this.dist(), remain: this.r.distance - this.along };
    }
    this.off = 0; this.started = true; this.along = Math.max(this.along - 15, m.at);
    const i = this.r.maneuvers.findIndex((v) => v.at > this.along - 5), v = this.r.maneuvers[i], d = v.at - this.along;
    const stage = this.stages.filter((s) => d <= s).pop();
    if (stage !== undefined && (this.said.get(i) ?? Infinity) > stage) {
      this.said.set(i, stage);
      const near = stage === this.stages[this.stages.length - 1];
      out.say.push(speak(v, near ? null : Math.max(10, Math.round(d / 10) * 10), this.r.maneuvers[i + 1]));
    }
    if (this.r.distance - this.along < 20) out.arrived = true;
    return { ...out, along: this.along, next: v, dist: d, remain: this.r.distance - this.along, brg: m.brg };
  }
  next() { return this.r.maneuvers.find((v) => v.at > this.along - 5); }
  dist() { return (this.next()?.at ?? 0) - this.along; }
  /** 通過済みの経由地の数 */
  passed() { return this.r.maneuvers.filter((m) => m.type === 'via' && m.at <= this.along + 20).length; }
}
