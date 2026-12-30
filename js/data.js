// 道路データの取得(Overpass API)と端末内キャッシュ。区画(約2.2km四方)単位で保存する。
export const CELL = { lat: 0.02, lon: 0.025 };
export const MAX_CELLS = 60;
export const TTL = 60 * 24 * 3600e3;
export const DEFAULT_ENDPOINTS = ['https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter'];

export const cellOf = (lat, lon) => [Math.floor(lat / CELL.lat + 1e-9), Math.floor(lon / CELL.lon + 1e-9)];
const KM = { lat: 111.195 };
export const distKm = (a, b) => Math.hypot((a.lat - b.lat) * KM.lat, (a.lon - b.lon) * KM.lat * Math.cos(a.lat * Math.PI / 180));

/** 地点列に沿った帯状の範囲に必要な区画 */
export function planCells(points) {
  const set = new Set();
  const put = (lat, lon, m) => {
    const dLat = m / KM.lat, dLon = m / (KM.lat * Math.cos(lat * Math.PI / 180));
    const [i0, j0] = cellOf(lat - dLat, lon - dLon), [i1, j1] = cellOf(lat + dLat, lon + dLon);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) set.add(`${i}_${j}`);
  };
  for (let k = 0; k < Math.max(1, points.length - 1); k++) {
    const a = points[k], b = points[k + 1] || a, d = distKm(a, b);
    const m = Math.min(2, Math.max(0.6, d * 0.2)), n = Math.max(1, Math.ceil(d / 0.5));
    for (let s = 0; s <= n; s++) put(a.lat + (b.lat - a.lat) * s / n, a.lon + (b.lon - a.lon) * s / n, m);
  }
  return [...set];
}

/** 区画の並びを、できるだけ少ない長方形にまとめる */
export function rects(keys) {
  const left = new Set(keys), res = [];
  for (const k of [...keys].sort((a, b) => { const [i, j] = a.split('_').map(Number), [p, q] = b.split('_').map(Number); return i - p || j - q; })) {
    if (!left.has(k)) continue;
    const [i, j] = k.split('_').map(Number);
    let w = 1; while (left.has(`${i}_${j + w}`)) w++;
    let h = 1; const row = (r) => { for (let c = 0; c < w; c++) if (!left.has(`${r}_${j + c}`)) return false; return true; };
    while (row(i + h)) h++;
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) left.delete(`${i + r}_${j + c}`);
    res.push([i * CELL.lat, j * CELL.lon, (i + h) * CELL.lat, (j + w) * CELL.lon].map((v) => +v.toFixed(4)));
  }
  return res;
}
const HW = '^(trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road|pedestrian|cycleway|path|footway|track)(_link)?$';
export function query(keys) {
  const w = rects(keys).map((r) => `way["highway"~"${HW}"](${r.join(',')});`).join('');
  return `[out:json][timeout:90];(${w})->.w;.w out body qt;node(w.w);out body qt;rel(bw.w)["type"="restriction"];out body qt;`;
}

const KEEP = /^(highway|service|name|ref|area|toll|motorroad|junction|width|est_width|maxwidth.*|lanes|oneway.*|cycleway.*|(motorcar|motor_vehicle|vehicle|bicycle|access)(:.*)?)$/;
/** Overpass の応答を区画ごとに分ける。区画をまたぐ道は両方に入れる */
export function split(json, keys) {
  const want = new Set(keys), pos = new Map(), cells = {}, wayCells = new Map();
  for (const k of keys) cells[k] = { ways: [], nodes: [], rels: [] };
  for (const el of json.elements) if (el.type === 'node') pos.set(el.id, el);
  for (const el of json.elements) {
    if (el.type !== 'way') continue;
    const nd = el.nodes.filter((n) => pos.has(n));
    if (nd.length < 2) continue;
    const g = [], hit = new Set(); let pi, pj;
    nd.forEach((n, x) => {
      const p = pos.get(n), [i, j] = cellOf(p.lat, p.lon); g.push(p.lat, p.lon);
      if (!x) { pi = i; pj = j; }
      for (let a = Math.min(i, pi); a <= Math.max(i, pi); a++) for (let b = Math.min(j, pj); b <= Math.max(j, pj); b++) if (want.has(`${a}_${b}`)) hit.add(`${a}_${b}`);
      pi = i; pj = j;
    });
    const t = {}; for (const k in el.tags) if (KEEP.test(k)) t[k] = el.tags[k];
    wayCells.set(el.id, hit);
    for (const k of hit) cells[k].ways.push({ id: el.id, nd, g, t });
    for (const n of nd) {                                // 信号・車止めは、道と同じ区画すべてに持たせる
      const p = pos.get(n), q = p.tags;
      if (q && (q.barrier || q.highway === 'traffic_signals' || q.crossing === 'traffic_signals')) for (const k of hit) cells[k].nodes.push({ id: n, lat: p.lat, lon: p.lon, t: q });
    }
  }
  for (const el of json.elements) {
    if (el.type !== 'relation') continue;
    const m = el.members.map(({ type, ref, role }) => ({ type, ref, role })), hit = new Set();
    for (const x of m) if (x.type === 'way') for (const k of wayCells.get(x.ref) || []) hit.add(k);
    for (const k of hit) cells[k].rels.push({ id: el.id, t: el.tags, m });
  }
  return cells;
}
export function merge(list) {
  const pick = (f) => { const m = new Map(); for (const c of list) for (const v of c[f]) m.set(v.id, v); return [...m.values()]; };
  return { ways: pick('ways'), nodes: pick('nodes'), rels: pick('rels') };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * 公開サーバーは混雑時に、HTTP 200 のままエラー文書や remark を返すことがあるので中身で判定する。
 * 混雑の応答の直後に再送すると、サーバー側で一定時間遮断される(2026-12 に実際に確認)。
 * そのため再試行は最大2回、15秒以上あけ、Retry-After があればそれに従う。遮断を告げたサーバーには送らない。
 */
export async function download(keys, endpoints, { fetchFn = fetch, wait = 15000, sleepFn = sleep, onTry = () => {} } = {}) {
  let last = '', pause = 0;
  const skip = new Set();
  for (let n = 0; n < 3; n++) {
    const url = endpoints.filter((e) => !skip.has(e))[n % Math.max(1, endpoints.length - skip.size)];
    if (!url) break;
    if (n) await sleepFn(Math.max(wait * n, pause));
    onTry(n);
    try {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 100e3);
      const res = await fetchFn(url, { method: 'POST', body: new URLSearchParams({ data: query(keys) }), signal: ctl.signal });
      const text = await res.text(); clearTimeout(timer);
      pause = (parseInt(res.headers?.get?.('retry-after'), 10) || 0) * 1000;
      if (/blocked/i.test(text)) { skip.add(url); last = 'サーバーから一時的に利用を止められています'; continue; }
      if (!res.ok) { last = `HTTP ${res.status}`; continue; }
      if (text[0] !== '{') { last = 'サーバー混雑'; continue; }
      const json = JSON.parse(text);
      if (/error/i.test(json.remark || '')) { last = 'サーバー混雑'; continue; }
      return json;
    } catch (e) { last = e.name === 'AbortError' ? '時間切れ' : '通信エラー'; }
  }
  throw new Error(last);
}

// ---- IndexedDB(使えない環境ではメモリだけで動く)
let dbp;
const open = () => dbp ??= new Promise((ok) => {
  try {
    const r = indexedDB.open('backstreet', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('cells');
    r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
  } catch { ok(null); }
});
const tx = async (mode, fn) => {
  const db = await open(); if (!db) return undefined;
  return new Promise((ok) => {
    const t = db.transaction('cells', mode), r = fn(t.objectStore('cells'));
    t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => ok(undefined);
  });
};
export const store = {
  get: (k) => tx('readonly', (s) => s.get(k)),
  put: (k, v) => tx('readwrite', (s) => s.put(v, k)),
  clear: () => tx('readwrite', (s) => s.clear()),
};
