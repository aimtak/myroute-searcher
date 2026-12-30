// OSM の道路データを、移動手段ごとの「通ってよい道の有向グラフ」に変換する。
// 交通規制の解釈はこのファイルに集約する。

export const CLS = { SMALL: 0, TERTIARY: 1, SECONDARY: 2, PRIMARY: 3, TRUNK: 4 };
const HIGHWAY_CLS = {
  trunk: 4, primary: 3, secondary: 2, tertiary: 1,
  unclassified: 0, residential: 0, living_street: 0, service: 0, road: 0,
  pedestrian: 0, cycleway: 0, path: 0, footway: 0, track: 0,
};
const DENY = new Set(['no', 'private', 'agricultural', 'forestry', 'emergency', 'permit', 'military', 'use_sidepath']);
const LIMITED = new Set(['destination', 'customers', 'delivery', 'residents']);
const ALLOW = new Set(['yes', 'designated', 'permissive', 'official']);
const ACCESS_KEYS = {
  car: ['motorcar', 'motor_vehicle', 'vehicle', 'access'],
  bicycle: ['bicycle', 'vehicle', 'access'],
};

function access(tags, mode, suffix = '') {
  for (const k of ACCESS_KEYS[mode]) {
    const v = tags[k + suffix];
    if (v !== undefined) return { key: k, value: v };
  }
  return null;
}

/** way が通れるか・割増係数・向きを返す。通れなければ null */
export function interpretWay(tags, mode, { carWidth = 1.7, override } = {}) {
  if (override === 'avoid') return null;
  const hw = (tags.highway || '').replace(/_link$/, '');
  if (!(hw in HIGHWAY_CLS)) return null;               // motorway, steps, construction などは対象外
  if (tags.area === 'yes' || tags.motorroad === 'yes' || tags.toll === 'yes') return null;

  const acc = access(tags, mode);
  if (acc && DENY.has(acc.value)) return null;
  const explicit = acc && ALLOW.has(acc.value) && acc.key !== 'access';
  let factor = 1;

  if (mode === 'car') {
    if (['pedestrian', 'cycleway', 'path', 'footway'].includes(hw) && !explicit) return null;
    if (hw === 'track') factor *= 4;
    const maxw = parseFloat(tags['maxwidth:physical'] ?? tags.maxwidth);
    if (maxw && maxw < carWidth) return null;
    const w = parseFloat(tags.width ?? tags.est_width);
    if (w && w < carWidth + 0.6) factor *= 4;
  } else {
    if ((hw === 'footway' || hw === 'pedestrian') && !explicit && acc?.value !== 'dismount') return null;
    if (hw === 'footway' || hw === 'pedestrian') factor *= 2;     // 自転車は車道が原則
    if (hw === 'path') factor *= explicit ? 1.1 : 2.5;
    if (hw === 'track') factor *= 2;
    if (acc?.value === 'dismount') factor *= 3;
  }
  if (hw === 'service' && ['parking_aisle', 'driveway', 'drive-through', 'emergency_access'].includes(tags.service)) factor *= 5;
  if (acc && LIMITED.has(acc.value)) factor *= 3;

  // 時間帯規制(通学路など)は時計で判定せず、割増+警告にする
  let timed = ACCESS_KEYS[mode].some((k) => /\b(no|private|destination)\s*@/.test(tags[k + ':conditional'] || ''));
  if (timed) factor *= 1.5;

  // 向き
  let fwd = true, back = true;
  const specific = mode === 'car' ? (tags['oneway:motorcar'] ?? tags['oneway:motor_vehicle']) : tags['oneway:bicycle'];
  let ow = specific ?? tags.oneway;
  if (ow === undefined && (tags.junction === 'roundabout' || tags.junction === 'circular')) ow = 'yes';
  if (mode === 'bicycle' && specific === undefined &&
      ['cycleway', 'cycleway:left', 'cycleway:right', 'cycleway:both'].some((k) => /^opposite/.test(tags[k] || ''))) ow = 'no';
  if (ow === 'reversible') return null;
  if (['yes', 'true', '1'].includes(ow)) back = false;
  else if (['-1', 'reverse'].includes(ow)) fwd = false;
  const cond = tags['oneway:conditional'] || '';
  if (specific === undefined && fwd && back && /\byes\s*@/.test(cond)) { back = false; timed = true; }
  if (specific === undefined && fwd && back && /-1\s*@/.test(cond)) { fwd = false; timed = true; }
  const af = access(tags, mode, ':forward'), ab = access(tags, mode, ':backward');
  if (af && DENY.has(af.value)) fwd = false;
  if (ab && DENY.has(ab.value)) back = false;
  if (override === 'fwd') { fwd = true; back = false; }
  if (override === 'back') { fwd = false; back = true; }
  if (!fwd && !back) return null;
  return { cls: HIGHWAY_CLS[hw], factor, fwd, back, timed };
}

/** 車止めなどで通り抜けできないノードか */
export function nodeBlocked(tags, mode) {
  const b = tags.barrier;
  const acc = access(tags, mode);
  if (acc) return DENY.has(acc.value);
  if (!b) return false;
  if (mode === 'car') return ['bollard', 'block', 'gate', 'chain', 'cycle_barrier', 'jersey_barrier', 'motorcycle_barrier', 'log', 'planter', 'stile', 'turnstile', 'kissing_gate', 'swing_gate'].includes(b);
  return ['stile', 'turnstile', 'kissing_gate'].includes(b);
}

const R = 6371008.8, RAD = Math.PI / 180;
export function projector(lat0, lon0) {
  const kx = R * RAD * Math.cos(lat0 * RAD), ky = R * RAD;
  return {
    xy: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    ll: (x, y) => [y / ky + lat0, x / kx + lon0],
  };
}

const GRID = 150; // m
const gkey = (i, j) => i * 100003 + j;

/**
 * raw: { ways:[{id, nd:[nodeId], g:[lat,lon,...], t:tags}], nodes:[{id,lat,lon,t}], rels:[{id,t,m:[{type,ref,role}]}] }
 */
export function buildGraph(raw, mode, opts = {}) {
  const overrides = opts.overrides || {};
  const w0 = raw.ways[0];
  const proj = projector(w0 ? w0.g[0] : 35.7, w0 ? w0.g[1] : 139.7);
  const idx = new Map(), ids = [], X = [], Y = [];
  const nodeOf = (id, lat, lon) => {
    let n = idx.get(id);
    if (n === undefined) {
      n = ids.length; idx.set(id, n); ids.push(id);
      const [x, y] = proj.xy(lat, lon); X.push(x); Y.push(y);
    }
    return n;
  };
  const from = [], to = [], way = [], mate = [], ways = [];
  for (const w of raw.ways) {
    const info = interpretWay(w.t, mode, { carWidth: opts.carWidth, override: overrides[w.id] });
    if (!info) continue;
    const wi = ways.length;
    ways.push({ id: w.id, name: w.t.name || w.t.ref || '', ...info });
    let prev = nodeOf(w.nd[0], w.g[0], w.g[1]);
    for (let k = 1; k < w.nd.length; k++) {
      const cur = nodeOf(w.nd[k], w.g[2 * k], w.g[2 * k + 1]);
      if (cur !== prev) {
        const e = from.length;
        if (info.fwd) { from.push(prev); to.push(cur); way.push(wi); mate.push(info.back ? e + 1 : -1); }
        if (info.back) { from.push(cur); to.push(prev); way.push(wi); mate.push(info.fwd ? e : -1); }
      }
      prev = cur;
    }
  }
  const N = ids.length, E = from.length;
  const x = Float64Array.from(X), y = Float64Array.from(Y);
  const len = new Float64Array(E), brg = new Float32Array(E), head = new Int32Array(N + 1), out = new Int32Array(E);
  for (let e = 0; e < E; e++) {
    const dx = x[to[e]] - x[from[e]], dy = y[to[e]] - y[from[e]];
    len[e] = Math.max(Math.hypot(dx, dy), 0.01);
    brg[e] = Math.atan2(dx, dy) / RAD;
    head[from[e] + 1]++;
  }
  for (let n = 0; n < N; n++) head[n + 1] += head[n];
  const fill = head.slice();
  for (let e = 0; e < E; e++) out[fill[from[e]]++] = e;

  // 交差する道の本数(向きを無視)と、その地点で一番大きい道の格
  const deg = new Uint8Array(N), main = new Uint8Array(N);
  for (let e = 0; e < E; e++) {
    const c = ways[way[e]].cls;
    if (c > main[from[e]]) main[from[e]] = c;
    if (c > main[to[e]]) main[to[e]] = c;
    if (mate[e] === -1 || mate[e] > e) { deg[from[e]]++; deg[to[e]]++; }
  }

  const blocked = new Uint8Array(N), signal = new Int32Array(N).fill(-1);
  const sig = [];
  for (const n of raw.nodes) {
    const i = idx.get(n.id);
    if (i !== undefined && nodeBlocked(n.t, mode)) blocked[i] = 1;
    if (n.t.highway === 'traffic_signals' || n.t.crossing === 'traffic_signals') sig.push(proj.xy(n.lat, n.lon));
  }
  // 1つの交差点に複数の信号ノードがあるので 40m 以内を1か所にまとめる
  const cl = [], sgrid = new Map();
  const near = (px, py, rad, fn) => {
    const ci = Math.floor(px / 50), cj = Math.floor(py / 50);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++)
      for (const s of sgrid.get(gkey(ci + a, cj + b)) || []) if (Math.hypot(s[0] - px, s[1] - py) <= rad) fn(s);
  };
  for (const [px, py] of sig) {
    let c = -1;
    near(px, py, 40, (s) => { if (c < 0) c = s[2]; });
    if (c < 0) { c = cl.length; cl.push([px, py]); }
    const k = gkey(Math.floor(px / 50), Math.floor(py / 50));
    if (!sgrid.has(k)) sgrid.set(k, []);
    sgrid.get(k).push([px, py, c]);
  }
  for (let n = 0; n < N; n++) {
    let best = deg[n] >= 3 ? 20 : 1;    // 交差点は 20m 以内の信号を、その交差点の信号とみなす
    near(x[n], y[n], best, (s) => {
      const d = Math.hypot(s[0] - x[n], s[1] - y[n]);
      if (d <= best) { best = d; signal[n] = s[2]; }
    });
  }

  // 右左折禁止など(via が1点のもの)
  const turns = new Map();
  let skippedRestrictions = 0;
  for (const r of raw.rels) {
    const t = r.t;
    const v = mode === 'car' ? (t['restriction:motorcar'] ?? t['restriction:motor_vehicle'] ?? t.restriction) : (t['restriction:bicycle'] ?? t.restriction);
    if (!v) { skippedRestrictions++; continue; }
    const ex = (t.except || '').split(';').map((s) => s.trim());
    if (ex.includes(mode === 'car' ? 'motorcar' : 'bicycle')) continue;
    const via = r.m.filter((m) => m.role === 'via');
    if (via.length !== 1 || via[0].type !== 'node') { skippedRestrictions++; continue; }
    const vn = idx.get(via[0].ref);
    if (vn === undefined) continue;
    const tos = r.m.filter((m) => m.role === 'to').map((m) => m.ref);
    for (const f of r.m.filter((m) => m.role === 'from')) {
      const k = f.ref + '|' + vn;
      if (!turns.has(k)) turns.set(k, { no: new Set(), only: null });
      const o = turns.get(k);
      if (v.startsWith('only_')) { o.only ??= new Set(); tos.forEach((w) => o.only.add(w)); }
      else if (v.startsWith('no_')) tos.forEach((w) => o.no.add(w));
    }
  }

  // 最寄り道路検索用の格子
  const grid = new Map();
  for (let e = 0; e < E; e++) {
    if (mate[e] !== -1 && mate[e] < e) continue;
    const ax = x[from[e]], ay = y[from[e]], bx = x[to[e]], by = y[to[e]];
    for (let i = Math.floor(Math.min(ax, bx) / GRID); i <= Math.floor(Math.max(ax, bx) / GRID); i++)
      for (let j = Math.floor(Math.min(ay, by) / GRID); j <= Math.floor(Math.max(ay, by) / GRID); j++) {
        const k = gkey(i, j); let a = grid.get(k);
        if (!a) grid.set(k, a = []);
        a.push(e);
      }
  }
  return {
    mode, proj, N, E, ids, x, y, from: Int32Array.from(from), to: Int32Array.from(to), way: Int32Array.from(way),
    mate: Int32Array.from(mate), len, brg, head, out, deg, main, blocked, signal, turns, ways, grid, idx, skippedRestrictions,
  };
}

/** 地点に近い道路を、道ごとに1つ、近い順に返す */
export function snap(g, lat, lon, { max = 300, spread = 40, k = 4 } = {}) {
  const [px, py] = g.proj.xy(lat, lon);
  const ci = Math.floor(px / GRID), cj = Math.floor(py / GRID), r = Math.ceil(max / GRID);
  const best = new Map();
  for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++)
    for (const e of g.grid.get(gkey(i, j)) || []) {
      const ax = g.x[g.from[e]], ay = g.y[g.from[e]], dx = g.x[g.to[e]] - ax, dy = g.y[g.to[e]] - ay;
      const L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / L2));
      const d = Math.hypot(ax + t * dx - px, ay + t * dy - py);
      const w = g.way[e], b = best.get(w);
      if (d <= max && (!b || d < b.d)) best.set(w, { e, t, d });
    }
  const a = [...best.values()].sort((p, q) => p.d - q.d);
  return a.filter((s) => s.d <= a[0].d + spread).slice(0, k);
}

export const edgeKey = (g, e) => `${g.ways[g.way[e]].id}:${g.ids[g.from[e]]}:${g.ids[g.to[e]]}`;
export function edgeFromKey(g, key) {
  const [w, a, b] = key.split(':').map(Number);
  const n = g.idx.get(a), m = g.idx.get(b);
  if (n === undefined || m === undefined) return -1;
  for (let i = g.head[n]; i < g.head[n + 1]; i++) if (g.to[g.out[i]] === m && g.ways[g.way[g.out[i]]].id === w) return g.out[i];
  return -1;
}
