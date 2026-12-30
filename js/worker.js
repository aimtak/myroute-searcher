// 道路データの保持と経路計算。画面を固めないよう別スレッドで動かす。
import * as D from './data.js';
import { buildGraph, snap } from './graph.js';
import { route, branches } from './router.js';
import { describe } from './guide.js';

const mem = new Map();
let endpoints = D.DEFAULT_ENDPOINTS, cached = null, last = null;

async function load(keys, refresh, post) {
  const miss = [], stale = new Map();
  for (const k of keys) {
    if (mem.has(k) && !refresh) continue;
    const v = await D.store.get(k);
    if (v && !refresh && Date.now() - v.at < D.TTL) mem.set(k, v);
    else { miss.push(k); if (v) stale.set(k, v); }
  }
  const CH = 8;
  for (let i = 0; i < miss.length; i += CH) {
    const part = miss.slice(i, i + CH);
    post({ progress: `道路データを取得中 ${i}/${miss.length} 区画` });
    try {
      const cells = D.split(await D.download(part, endpoints, { onTry: (n) => n && post({ progress: 'サーバーが混雑中。待って再試行しています' }) }), part);
      for (const k of part) { const v = { ...cells[k], at: Date.now() }; mem.set(k, v); await D.store.put(k, v); }
    } catch (e) {
      if (!part.every((k) => mem.has(k) || stale.has(k))) throw e;
      for (const k of part) if (!mem.has(k)) mem.set(k, stale.get(k));   // 古くても、あるものは使う
    }
  }
  return miss.length;
}

function graph(keys, o) {
  // 一度読んだ範囲は再利用する(スライダー操作のたびに作り直さない)
  const sig = JSON.stringify([o.mode, o.carWidth, o.overrides]);
  if (cached && cached.sig === sig && keys.every((k) => cached.keys.has(k)) && keys.every((k) => cached.at.get(k) === mem.get(k).at)) return cached.g;
  const raw = D.merge(keys.map((k) => mem.get(k)));
  if (!raw.ways.length) throw new Error('この範囲に道路データがありません');
  const g = buildGraph(raw, o.mode, o);
  cached = { sig, keys: new Set(keys), at: new Map(keys.map((k) => [k, mem.get(k).at])), g };
  return g;
}

const api = {
  async config(a) { if (a.endpoints?.length) endpoints = a.endpoints; },
  async route(a, post) {
    const keys = D.planCells(a.points);
    if (keys.length > D.MAX_CELLS) return { error: 'far' };
    const fetched = await load(keys, a.refresh, post);
    post({ progress: '経路を計算中' });
    const g = graph(keys, a);
    let res = route(g, a), dropped = false;
    if (res.error === 'lock') { res = route(g, { ...a, lock: null }); dropped = true; }
    if (res.error) return res;
    const main = describe(g, res);
    let base = null;
    if (a.compare) { const b = route(g, { points: a.points, avoid: 0 }); if (!b.error) base = describe(g, b); }
    last = { g, res };
    return { main, base, dropped, fetched, dataAt: Math.min(...keys.map((k) => mem.get(k).at)) };
  },
  async branches({ i }) { return branches(last.g, last.res.steps, i); },
  async near({ lat, lon }) {
    if (!cached) return null;
    const s = snap(cached.g, lat, lon, { max: 40, k: 1 })[0];
    if (!s) return null;
    const g = cached.g, w = g.ways[g.way[s.e]], r = [...mem.values()].flatMap((c) => c.ways).find((v) => v.id === w.id);
    const cs = []; for (let k = 0; k < r.g.length; k += 2) cs.push([r.g[k + 1], r.g[k]]);
    return { id: w.id, name: w.name, cls: w.cls, oneway: !(w.fwd && w.back), coords: cs };
  },
  async oneways() {
    if (!cached) return [];
    const g = cached.g, res = [];
    const by = new Map();
    for (let e = 0; e < g.E; e++) if (g.mate[e] === -1) { const w = g.way[e]; if (!by.has(w)) by.set(w, []); by.get(w).push(e); }
    const p = (n) => { const [a, b] = g.proj.ll(g.x[n], g.y[n]); return [+b.toFixed(6), +a.toFixed(6)]; };
    for (const [w, es] of by) { if (!g.ways[w].fwd) es.reverse(); res.push([p(g.from[es[0]]), ...es.map((e) => p(g.to[e]))]); }
    return res;
  },
  async clear() { mem.clear(); cached = null; await D.store.clear(); },
};
let chain = Promise.resolve();
self.onmessage = ({ data: { id, fn, args } }) => {
  chain = chain.then(async () => {
    try { self.postMessage({ id, ok: await api[fn](args || {}, (m) => self.postMessage({ id, ...m })) }); }
    catch (e) { self.postMessage({ id, err: e.message }); }
  });
};
