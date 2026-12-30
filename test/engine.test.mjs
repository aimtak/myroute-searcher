import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, interpretWay, nodeBlocked, snap } from '../js/graph.js';
import { route, canTurn, profile, branches, crossing } from '../js/router.js';
import { describe, Tracker, pointAt, speak } from '../js/guide.js';
import { city, raw, rng } from './city.mjs';

const W = (t, m = 'car', o) => interpretWay({ highway: 'residential', ...t }, m, o);
const dir = (r) => r && (r.fwd ? 'f' : '') + (r.back ? 'b' : '');

test('一方通行タグの解釈', () => {
  assert.equal(dir(W({})), 'fb');
  assert.equal(dir(W({ oneway: 'yes' })), 'f');
  assert.equal(dir(W({ oneway: '-1' })), 'b');
  assert.equal(dir(W({ junction: 'roundabout' })), 'f');
  assert.equal(dir(W({ oneway: 'yes', 'oneway:bicycle': 'no' })), 'f');
  assert.equal(dir(W({ oneway: 'yes', 'oneway:bicycle': 'no' }, 'bicycle')), 'fb');   // 自転車を除く
  assert.equal(dir(W({ oneway: 'yes' }, 'bicycle')), 'f');                             // 除外がなければ自転車も従う
  const t = W({ 'oneway:conditional': 'yes @ (07:00-09:00)' });
  assert.equal(dir(t), 'f'); assert.equal(t.timed, true);
  assert.equal(dir(W({}, 'car', { override: 'back' })), 'b');
  assert.equal(W({}, 'car', { override: 'avoid' }), null);
});
test('通行できる道の判定', () => {
  assert.equal(W({ access: 'private' }), null);
  assert.equal(W({ motor_vehicle: 'no' }), null);
  assert.ok(W({ motor_vehicle: 'no' }, 'bicycle'));
  assert.equal(W({ highway: 'motorway' }), null);
  assert.equal(W({ highway: 'footway' }, 'bicycle'), null);
  assert.ok(W({ highway: 'footway', bicycle: 'yes' }, 'bicycle'));
  assert.equal(W({ maxwidth: '1.5' }), null);
  assert.ok(W({ access: 'no', motorcar: 'yes' }));
  assert.ok(nodeBlocked({ barrier: 'bollard' }, 'car'));
  assert.ok(!nodeBlocked({ barrier: 'bollard' }, 'bicycle'));
});

// 小さな格子: 0-1-2 / 3-4-5 / 6-7-8 (下から上へ)
function mini(tags = {}, extra = []) {
  const s = 100 / 111195, c = Math.cos(35.6 * Math.PI / 180), els = [];
  for (let i = 0; i < 9; i++) els.push({ type: 'node', id: i + 1, lat: 35.6 + Math.floor(i / 3) * s, lon: 139.7 + (i % 3) * s / c, tags: tags['n' + i] });
  let id = 1;
  const add = (a, b) => els.push({ type: 'way', id: 100 * (a + 1) + b + 1, nodes: [a + 1, b + 1], tags: { highway: 'residential', ...tags[`${a}-${b}`] } });
  for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) { const i = r * 3 + k; if (k < 2) add(i, i + 1); if (r < 2) add(i, i + 3); }
  els.push(...extra);
  return raw({ elements: els });
}
const P = (g, id) => { const [lat, lon] = g.proj.ll(g.x[g.idx.get(id)], g.y[g.idx.get(id)]); return { lat, lon }; };
const nodesOf = (g, r) => [g.ids[g.from[r.steps[0].e]], ...r.steps.map((s) => g.ids[g.to[s.e]])];
const mid = (a, b) => ({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });

test('右左折禁止を守る', () => {
  const rel = (restriction, extra) => ({ type: 'relation', id: 1, tags: { type: 'restriction', restriction, ...extra }, members: [{ type: 'way', ref: 102, role: 'from' }, { type: 'node', ref: 2, role: 'via' }, { type: 'way', ref: 205, role: 'to' }] });
  const run = (extra, mode = 'car') => {
    const g = buildGraph(mini({}, extra), mode), s = mid(P(g, 1), P(g, 2)), e = mid(P(g, 2), P(g, 5));
    const r = route(g, { points: [s, e], avoid: 0 });
    return describe(g, r).distance;
  };
  assert.ok(Math.abs(run([]) - 100) < 1);
  assert.ok(run([rel('no_left_turn')]) > 250);
  assert.ok(Math.abs(run([rel('no_left_turn', { except: 'bicycle' })], 'bicycle') - 100) < 1);
});
test('車止めは車だけ通れない', () => {
  for (const [mode, ok] of [['car', false], ['bicycle', true]]) {
    const g = buildGraph(mini({ n4: { barrier: 'bollard' } }), mode);
    const r = route(g, { points: [mid(P(g, 4), P(g, 5)), mid(P(g, 5), P(g, 6))], avoid: 0 });
    assert.equal(Math.abs(describe(g, r).distance - 100) < 1, ok);
  }
});
test('大通り: 弱なら直進、強なら裏道へ', () => {
  const t = { '3-4': { highway: 'primary' }, '4-5': { highway: 'primary' } };
  const g = buildGraph(mini(t), 'car');
  const go = (avoid) => describe(g, route(g, { points: [P(g, 4), P(g, 6)].map((p) => ({ ...p })), avoid }));
  assert.ok(Math.abs(go(0).distance - 200) < 1);
  assert.ok(go(1).byCls[3] < 1);
  assert.ok(go(1).distance < 420);
});
test('信号のない大通りの横断を検出し、信号があれば警告しない', () => {
  const t = { '1-4': { highway: 'primary' }, '4-7': { highway: 'primary' } };
  for (const sig of [false, true]) {
    const g = buildGraph(mini({ ...t, ...(sig ? { n4: { highway: 'traffic_signals' } } : {}) }), 'car');
    const d = describe(g, route(g, { points: [mid(P(g, 4), P(g, 5)), mid(P(g, 5), P(g, 6))], avoid: 0 }));
    assert.equal(d.bare, sig ? 0 : 1); assert.equal(d.signals, sig ? 1 : 0);
    assert.deepEqual(d.maneuvers.map((m) => m.type), sig ? ['arrive'] : ['cross', 'arrive']);
  }
});

// 総当たり(状態=有向区間のベルマンフォード)と比べて、A* が本当に最小コストかを確かめる
function brute(g, p, s0, t0, avoid) {
  const src = snap(g, s0.lat, s0.lon), dst = snap(g, t0.lat, t0.lon);
  const pr = profile(g.mode, avoid);
  const ec = (e) => g.len[e] * pr.cls[g.ways[g.way[e]].cls] * g.ways[g.way[e]].factor;
  const sc = (e) => { const s = g.signal[g.to[e]]; return s >= 0 && s !== g.signal[g.from[e]] ? pr.signal : 0; };
  const tc = (e, f) => { if (f === g.mate[e]) return pr.uturn; const x = crossing(g, e, f); if (!x) return 0; return (x.ang > 45 ? pr.right : x.ang < -45 ? pr.left : 0) + (x.big ? pr.bare[x.level][x.big] : 0); };
  const both = (a) => a.flatMap((s) => [{ e: s.e, t: s.t, c: s.d * 4 }, ...(g.mate[s.e] >= 0 ? [{ e: g.mate[s.e], t: 1 - s.t, c: s.d * 4 }] : [])]);
  const G = new Float64Array(g.E).fill(Infinity), S = both(src), T = both(dst); let best = Infinity;
  for (const s of S) { G[s.e] = Math.min(G[s.e], s.c + (1 - s.t) * ec(s.e) + sc(s.e)); for (const t of T) if (t.e === s.e && t.t >= s.t) best = Math.min(best, s.c + t.c + (t.t - s.t) * ec(s.e)); }
  for (let ch = true; ch;) { ch = false; for (let e = 0; e < g.E; e++) if (G[e] < Infinity) for (let i = g.head[g.to[e]]; i < g.head[g.to[e] + 1]; i++) { const f = g.out[i]; if (!canTurn(g, e, f)) continue; const v = G[e] + tc(e, f) + ec(f) + sc(f); if (v < G[f] - 1e-9) { G[f] = v; ch = true; } } }
  for (const t of T) for (let e = 0; e < g.E; e++) if (g.to[e] === g.from[t.e] && canTurn(g, e, t.e)) best = Math.min(best, G[e] + tc(e, t.e) + t.t * ec(t.e) + t.c);
  return best;
}
import { searchLeg } from '../js/router.js';
const both = (g, p) => snap(g, p.lat, p.lon).flatMap((s) => [{ e: s.e, t: s.t, c: s.d * 4 }, ...(g.mate[s.e] >= 0 ? [{ e: g.mate[s.e], t: 1 - s.t, c: s.d * 4 }] : [])]);
test('300通りの乱数の街で、総当たりの最小コストと一致', () => {
  let found = 0;
  for (let k = 0; k < 300; k++) {
    const r = rng(k + 7), mode = k % 2 ? 'car' : 'bicycle';
    const g = buildGraph(raw(city({ n: 9, m: 9, seed: k + 1, big: 4, onewayRate: .5, drop: .2 })), mode);
    const q = () => ({ lat: 35.67 + r() * 480 / 111195, lon: 139.7 + r() * 480 / 90200 });
    const s = q(), t = q(), avoid = [0, .3, .7, 1][k % 4], pr = profile(mode, avoid);
    const a = searchLeg(g, pr, both(g, s), t), b = brute(g, pr, s, t, avoid);
    if (!a) { assert.equal(b, Infinity); continue; }
    found++; assert.ok(Math.abs(a.cost - b) < 1e-6, `#${k}: ${a.cost} vs ${b}`);
  }
  assert.ok(found > 200, String(found));
});
test('結果の経路に逆走・禁止右左折・途切れがない', () => {
  const json = city({ n: 60, m: 60, seed: 3 }), R = raw(json), tag = new Map(R.ways.map((w) => [w.id, w]));
  for (const mode of ['car', 'bicycle']) {
    const g = buildGraph(R, mode), r = rng(5);
    for (let k = 0; k < 60; k++) {
      const q = () => ({ lat: 35.67 + r() * 3500 / 111195, lon: 139.7 + r() * 3500 / 90200 });
      const res = route(g, { points: [q(), q(), q()], avoid: r() });
      if (res.error) continue;
      res.steps.forEach((s, i) => {
        const w = tag.get(g.ways[g.way[s.e]].id), along = w.nd[0] === g.ids[g.from[s.e]];
        const ow = mode === 'bicycle' && w.t['oneway:bicycle'] === 'no' ? undefined : w.t.oneway;
        if (ow === 'yes') assert.ok(along); if (ow === '-1') assert.ok(!along);
        const p = res.steps[i - 1];
        if (p) assert.ok((p.e === s.e && p.t1 === s.t0) || (p.t1 === 1 && s.t0 === 0 && canTurn(g, p.e, s.e)));
      });
    }
  }
});
test('分岐: 選ぶ前の区間は変わらず、選んだ道を必ず通る', () => {
  const g = buildGraph(raw(city({ n: 40, m: 40, seed: 9 })), 'car');
  const points = [{ lat: 35.672, lon: 139.702 }, { lat: 35.68, lon: 139.71 }, { lat: 35.689, lon: 139.722 }];
  const r0 = route(g, { points, avoid: .6 }), d0 = describe(g, r0);
  let n = 0;
  for (const nd of d0.nodes) for (const b of branches(g, r0.steps, nd.i)) {
    const lock = { steps: [...d0.steps.slice(0, nd.i + 1), ...b.keys.map((k) => [k, 0, 1])], legEnds: d0.legEnds.filter((x) => x <= nd.i) };
    const r1 = route(g, { points, avoid: .6, lock });
    if (r1.error) { assert.equal(r1.error, 'unreachable'); continue; }
    const d1 = describe(g, r1);
    assert.deepEqual(d1.steps.slice(0, lock.steps.length), lock.steps);
    assert.equal(d1.maneuvers.filter((m) => m.type === 'via').length, 1);
    n++;
  }
  assert.ok(n > 20, String(n));
});
test('走行の模擬: 誤差があっても全ての曲がり角を案内して到着', () => {
  const g = buildGraph(raw(city({ n: 40, m: 40, seed: 9 })), 'car'), r = rng(2);
  const d = describe(g, route(g, { points: [{ lat: 35.672, lon: 139.702 }, { lat: 35.689, lon: 139.722 }], avoid: .8 }));
  const tr = new Tracker(d, 'car'); let arrived = false, off = false; const near = new Set();
  for (let q = 0; q <= d.distance; q += 8) {
    const [lon, lat] = pointAt(d.coords, d.cum, q);
    const u = tr.update({ lon: lon + (r() - .5) * 16 / 90200, lat: lat + (r() - .5) * 16 / 111195, acc: 10 });
    off ||= u.off; arrived ||= u.arrived; assert.ok(Math.abs(u.along - q) < 45, `${u.along} vs ${q}`);
    if (u.say.length) near.add(d.maneuvers.indexOf(u.next));
  }
  assert.ok(arrived); assert.ok(!off);
  d.maneuvers.forEach((m, i) => { if (m.at > 10) assert.ok(near.has(i), `案内漏れ ${i} ${m.type}`); });
  const t2 = new Tracker(d, 'car'); let o = false;
  for (let k = 0; k < 3; k++) o = t2.update({ lon: 139.73, lat: 35.66, acc: 10 }).off;
  assert.ok(o);
});
test('案内文', () => {
  assert.equal(speak({ at: 0, type: 'right', big: 'right' }, 100, { at: 40, type: 'left' }), 'およそ100メートル先、右方向です。信号のない大通りに出ます。注意してください。そのあとすぐ、左方向です。');
});
