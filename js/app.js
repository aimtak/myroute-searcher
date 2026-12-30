import { Tracker, pointAt, actionText, warnText } from './guide.js';

const $ = (id) => document.getElementById(id);
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('bs.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bs.' + k, JSON.stringify(v)); return true; } catch { return false; } },
};
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- 状態
const S = {
  points: { start: null, vias: [], goal: null }, lock: null, history: [],
  mode: LS.get('mode', 'car'), avoid: LS.get('avoid', 60), width: LS.get('width', 1.7),
  overrides: LS.get('overrides', {}), base: LS.get('base', 'gsi'),
  r: null, pick: null, branch: null, nav: null, dataAt: 0,
};

// ---- 計算スレッドとのやりとり
const worker = new Worker('js/worker.js', { type: 'module' });
const wait = new Map(); let seq = 0;
worker.onmessage = ({ data }) => {
  const w = wait.get(data.id); if (!w) return;
  if (data.progress) return w.progress?.(data.progress);
  wait.delete(data.id); data.err ? w.no(new Error(data.err)) : w.ok(data.ok);
};
worker.onerror = () => { for (const w of wait.values()) w.no(new Error('計算処理を起動できません')); wait.clear(); };
const call = (fn, args, progress) => new Promise((ok, no) => { const id = ++seq; wait.set(id, { ok, no, progress }); worker.postMessage({ id, fn, args }); });

// ---- 地図
const OSM = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>';
const BASE = {
  gsi: { type: 'raster', tileSize: 256, minzoom: 9, maxzoom: 18, tiles: ['https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png'], attribution: `<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a> | 道路 ${OSM}` },
  osm: { type: 'raster', tileSize: 256, maxzoom: 19, tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], attribution: OSM },
};
const fc = (features = []) => ({ type: 'FeatureCollection', features });
const line = (coordinates, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } });
const point = (coordinates, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates } });
const src = () => ({ type: 'geojson', data: fc() });
const w = (a, b) => ['interpolate', ['linear'], ['zoom'], 11, a, 18, b];
const round = { 'line-cap': 'round', 'line-join': 'round' };
const map = new maplibregl.Map({
  container: 'map', center: LS.get('center', [139.7671, 35.6812]), zoom: LS.get('zoom', 14), minZoom: 9, maxZoom: 19, maxPitch: 60,
  attributionControl: false,
  style: {
    version: 8,
    sources: { gsi: BASE.gsi, osm: BASE.osm, base: src(), route: src(), oneway: src(), nodes: src(), branch: src(), ends: src(), road: src() },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#eef0f3' } },
      { id: 'gsi', type: 'raster', source: 'gsi', layout: { visibility: S.base === 'gsi' ? 'visible' : 'none' } },
      { id: 'osm', type: 'raster', source: 'osm', layout: { visibility: S.base === 'osm' ? 'visible' : 'none' } },
      { id: 'base', type: 'line', source: 'base', layout: round, paint: { 'line-color': '#5b6577', 'line-width': w(3, 7), 'line-opacity': .55 } },
      { id: 'case', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#fff', 'line-width': w(7, 17) } },
      { id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': ['match', ['get', 'cls'], 0, '#1261d6', 1, '#e0a100', '#d9480f'], 'line-width': w(4, 11) } },
      { id: 'road', type: 'line', source: 'road', layout: round, paint: { 'line-color': '#14213a', 'line-width': 5, 'line-opacity': .6 } },
      { id: 'nodes', type: 'circle', source: 'nodes', minzoom: 13.5, paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 13.5, 2.5, 17, 7], 'circle-color': ['case', ['get', 'signal'], '#14213a', '#fff'],
        'circle-stroke-color': ['case', ['get', 'signal'], '#fff', '#14213a'], 'circle-stroke-width': 1.5 } },
      { id: 'branch', type: 'line', source: 'branch', layout: round, paint: { 'line-color': '#d6207f', 'line-width': 7, 'line-dasharray': [1, 1.6] } },
      { id: 'ends', type: 'circle', source: 'ends', paint: { 'circle-radius': 11, 'circle-color': '#d6207f', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } },
    ],
  },
});
map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-left');
if (location.hostname === 'localhost') window.__map = map;   // 自動テスト用
const set = (id, f) => ready.then(() => map.getSource(id).setData(fc(f)));
const ready = new Promise((ok) => map.on('load', () => {
  const icon = (draw) => { const c = document.createElement('canvas'); c.width = c.height = 48; const x = c.getContext('2d'); draw(x); return x.getImageData(0, 0, 48, 48); };
  // 一方通行: 向きを示す矢印 / 信号のない大通り: 注意の三角
  map.addImage('ow', icon((x) => { x.lineWidth = 6; x.lineCap = x.lineJoin = 'round'; x.strokeStyle = '#0b3fa8'; x.beginPath(); x.moveTo(8, 24); x.lineTo(38, 24); x.moveTo(27, 13); x.lineTo(38, 24); x.lineTo(27, 35); x.stroke(); }), { pixelRatio: 3 });
  map.addImage('warn', icon((x) => { x.lineJoin = 'round'; x.lineWidth = 5; x.beginPath(); x.moveTo(24, 6); x.lineTo(43, 40); x.lineTo(5, 40); x.closePath(); x.fillStyle = '#ffc400'; x.strokeStyle = '#14213a'; x.fill(); x.stroke(); x.fillStyle = '#14213a'; x.fillRect(21.5, 17, 5, 11); x.fillRect(21.5, 31, 5, 5); }), { pixelRatio: 2 });
  map.addLayer({ id: 'oneway', type: 'symbol', source: 'oneway', minzoom: 15, layout: { 'symbol-placement': 'line', 'symbol-spacing': 70, 'icon-image': 'ow', 'icon-allow-overlap': true, 'icon-padding': 0 } }, 'road');
  map.addLayer({ id: 'warn', type: 'symbol', source: 'nodes', minzoom: 12.5, filter: ['==', ['get', 'warn'], true], layout: { 'icon-image': 'warn', 'icon-allow-overlap': true } }, 'branch');
  ok();
}));
map.on('moveend', () => { if (!S.nav) { const c = map.getCenter(); LS.set('center', [c.lng, c.lat]); LS.set('zoom', map.getZoom()); } });
const sizer = new ResizeObserver(() => document.documentElement.style.setProperty('--sheet', $('sheet').offsetHeight + 'px'));
sizer.observe($('sheet'));

// ---- 表示の部品
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const fmt = (m) => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : Math.round(m / 10) * 10 + ' m';
const mins = (s) => { const m = Math.max(1, Math.round(s / 60)); return m >= 60 ? `約${Math.floor(m / 60)}時間${m % 60}分` : `約${m}分`; };
function status(t, err) { const s = $('status'); s.hidden = !t; s.textContent = t || ''; s.classList.toggle('err', !!err); }
const markers = [];
function drawPoints() {
  markers.splice(0).forEach((m) => m.remove());
  const { start, vias, goal } = S.points, ol = $('points'); ol.replaceChildren();
  const row = (p, kind, label, txt, del) => {
    markers.push(new maplibregl.Marker({ element: el('div', { className: 'mk ' + kind, textContent: txt }) }).setLngLat([p.lon, p.lat]).addTo(map));
    ol.append(el('li', {}, el('b', { textContent: label }), el('span', { textContent: p.name }), el('button', { type: 'button', textContent: '外す', ariaLabel: `${label}(${p.name})を外す`, onclick: () => { push(); del(); S.lock = null; changed(); } })));
  };
  if (start) row(start, 'start', '出発', '発', () => { S.points.start = null; });
  vias.forEach((v, i) => row(v, 'via', '経由', i + 1, () => { S.points.vias = vias.filter((x) => x !== v); }));
  if (goal) row(goal, 'goal', '目的', '着', () => { S.points.goal = null; });
  ol.hidden = !ol.children.length; $('empty').hidden = !!ol.children.length;
}
function push() { S.history.push({ points: { ...S.points, vias: [...S.points.vias] }, lock: S.lock }); if (S.history.length > 50) S.history.shift(); $('undo').hidden = false; }
$('undo').onclick = () => { const h = S.history.pop(); if (!h) return; Object.assign(S, h); $('undo').hidden = !S.history.length; endBranch(); changed(); };

// ---- 経路計算
const ERR = { far: '範囲が広すぎます。25km くらいまでの距離で指定してください。', start: '出発地の近くに通れる道が見つかりません。', goal: '目的地(または経由地)の近くに通れる道が見つかりません。', unreachable: '通れる道だけではつながりません。避けている道や車幅の設定を見直してください。' };
let token = 0, fitNext = false;
const args = () => ({ points: [S.points.start, ...S.points.vias, S.points.goal].map(({ lat, lon }) => ({ lat, lon })), mode: S.mode, avoid: S.avoid / 100, carWidth: S.width, overrides: S.overrides, lock: S.lock, compare: true });
async function changed({ refresh } = {}) {
  drawPoints(); const my = ++token;
  if (!S.points.start || !S.points.goal) { clearRoute(); status(S.points.goal || S.points.start ? (S.points.goal ? '出発地を指定してください。' : '目的地を指定してください。') : ''); return; }
  status('経路を計算中');
  try {
    const x = await call('route', { ...args(), refresh }, (t) => my === token && status(t));
    if (my !== token) return;
    if (x.error) { clearRoute(); return status(ERR[x.error] || '経路を計算できません。', true); }
    if (x.dropped) { S.lock = null; status('選んだ分岐の道が今の設定では通れないため、解除して計算し直しました。'); } else status('');
    S.r = x.main; S.dataAt = x.dataAt; drawRoute(x.main, x.base);
    if (fitNext) { fitNext = false; const b = new maplibregl.LngLatBounds(); x.main.coords.forEach((c) => b.extend(c)); map.fitBounds(b, { padding: { top: 90, left: 40, right: 60, bottom: innerWidth < 760 ? $('sheet').offsetHeight + 30 : 60 }, animate: !reduce, maxZoom: 17 }); }
    call('oneways').then((o) => set('oneway', o.map((c) => line(c))));
  } catch (e) { if (my === token) { clearRoute(); status(`道路データを取得できませんでした(${e.message})。少し待ってから「取り直す」を試してください。`, true); } }
}
function clearRoute() { S.r = null; for (const s of ['route', 'base', 'nodes']) set(s, []); $('route').hidden = $('actions').hidden = true; }
const segLines = (r) => r.segs.map((s) => line(r.coords.slice(s.from, s.to + 1), { cls: s.cls }));
function drawRoute(r, base) {
  set('route', segLines(r));
  const big = (x) => x.byCls[2] + x.byCls[3] + x.byCls[4];
  const same = !base || Math.abs(base.distance - r.distance) < 15 && Math.abs(big(base) - big(r)) < 15;
  set('base', same ? [] : [line(base.coords)]);
  set('nodes', r.nodes.map((n) => point(n.c, { i: n.i, signal: n.signal, warn: !!n.warn })));
  $('km').textContent = fmt(r.distance); $('min').textContent = mins(r.time);
  const g = [r.byCls[0], r.byCls[1], big(r)], strip = $('strip');
  strip.replaceChildren(...r.segs.map((s) => { const i = el('i', { className: 'c' + s.cls }); i.style.flex = r.cum[s.to] - r.cum[s.from]; return i; }));
  strip.setAttribute('aria-label', `裏道 ${fmt(g[0])}、中くらいの道 ${fmt(g[1])}、大通り ${fmt(g[2])}`);
  $('diff').textContent = same ? `最短ルートと同じです。大通りは ${fmt(big(r))}。`
    : `最短より +${fmt(Math.max(0, r.distance - base.distance))}。大通りは ${fmt(big(base))} → ${fmt(big(r))}。`;
  const notes = [];
  if (r.bare) notes.push(`⚠ 信号のない大通りの横断・合流が ${r.bare} か所`);
  if (r.timed.length) notes.push(`⚠ 時間帯で規制が変わる道を ${r.timed.length} 本通ります。標識を確認してください`);
  notes.push(`信号 ${r.signals} か所`, '地図の丸をタップすると別の道を選べます');
  $('notes').replaceChildren(...notes.map((t) => el('li', { textContent: t })));
  $('route').hidden = $('actions').hidden = false;
}

// ---- 地点の指定
async function setPoint(kind, p) {
  push(); S.lock = null;
  if (kind === 'via') S.points.vias = [...S.points.vias, p]; else S.points[kind] = p;
  closePick(); fitNext = true;
  if (kind !== 'start' && !S.points.start) {
    status('現在地を確認中');
    try { const c = await here(); S.points.start = { lat: c.latitude, lon: c.longitude, name: '現在地' }; }
    catch { drawPoints(); return status('現在地を取得できません。地図をタップして出発地を指定してください。', true); }
  }
  changed();
}
const here = () => new Promise((ok, no) => navigator.geolocation ? navigator.geolocation.getCurrentPosition((p) => ok(p.coords), no, { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }) : no());
let me;
const showMe = (lon, lat) => { me ??= new maplibregl.Marker({ element: el('div', { className: 'me' }) }); me.setLngLat([lon, lat]).addTo(map); };
$('locate').onclick = async () => { try { const c = await here(); showMe(c.longitude, c.latitude); map.easeTo({ center: [c.longitude, c.latitude], zoom: Math.max(15, map.getZoom()), animate: !reduce }); } catch { status('現在地を取得できません。端末の位置情報の設定を確認してください。', true); } };

function openPick(p) {
  S.pick = p; $('pick-t').textContent = p.name; $('pick').hidden = false; $('road').hidden = true; set('road', []);
  const m = openPick.m ??= new maplibregl.Marker({ color: '#14213a' }); m.setLngLat([p.lon, p.lat]).addTo(map);
  document.querySelector('[data-p=via]').hidden = !S.points.goal;
  call('near', { lat: p.lat, lon: p.lon }).then((r) => {
    if (S.pick !== p || !r) return;
    S.pick.road = r; $('road').hidden = false; set('road', [line(r.coords)]);
    $('road-t').textContent = (r.name || '名前のない道') + (r.oneway ? '(一方通行)' : '');
  }).catch(() => {});
}
function closePick() { S.pick = null; $('pick').hidden = true; openPick.m?.remove(); set('road', []); }
$('pick-x').onclick = closePick;
$('pick').querySelectorAll('[data-p]').forEach((b) => b.onclick = () => { const { lat, lon, name } = S.pick; setPoint(b.dataset.p, { lat, lon, name }); });
$('road-avoid').onclick = () => { const r = S.pick.road; S.overrides = { ...S.overrides, [r.id]: 'avoid' }; LS.set('overrides', S.overrides); LS.set('roadnames', { ...LS.get('roadnames', {}), [r.id]: r.name || '名前のない道' }); closePick(); changed(); };

// ---- 分岐の選択
map.on('click', (e) => {
  if (S.nav) return;
  const box = [[e.point.x - 16, e.point.y - 16], [e.point.x + 16, e.point.y + 16]];
  const hit = (layers) => map.queryRenderedFeatures(box, { layers }).map((f) => ({ f, d: f.geometry.type === 'Point' ? map.project(f.geometry.coordinates).dist(e.point) : 20 })).sort((a, b) => a.d - b.d)[0]?.f;
  if (S.branch) { const f = hit(['ends', 'branch']); if (f) return choose(S.branch.list[f.properties.k]); return endBranch(); }
  const n = S.r && $('pick').hidden && hit(['nodes', 'warn']);
  if (n) return startBranch(n.properties.i);
  $('results').hidden = true; document.activeElement?.blur?.();
  openPick({ lat: e.lngLat.lat, lon: e.lngLat.lng, name: '地図で選んだ地点' });
});
async function startBranch(i) {
  const list = await call('branches', { i });
  const n = S.r.nodes.find((v) => v.i === i);
  hint(list.length ? '進みたい道をタップ' : 'ここから曲がれる別の道はありません');
  S.branch = { i, list };
  set('branch', list.map((b, k) => line(b.coords, { k }))); set('ends', list.map((b, k) => point(b.coords[b.coords.length - 1], { k })));
  const pad = innerWidth < 760 ? $('sheet').offsetHeight : 0;
  map.easeTo({ center: n.c, zoom: Math.max(16.5, map.getZoom()), padding: { bottom: pad, top: 0, left: 0, right: 0 }, animate: !reduce });
}
function hint(t) { $('hint').hidden = !t; $('hint').firstElementChild.textContent = t || ''; }
function endBranch() { S.branch = null; hint(''); set('branch', []); set('ends', []); map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); }
$('hint-x').onclick = endBranch;
function choose(b) {
  const { i } = S.branch; push();
  S.lock = { steps: [...S.r.steps.slice(0, i + 1), ...b.keys.map((k) => [k, 0, 1])], legEnds: S.r.legEnds.filter((x) => x <= i) };
  endBranch(); changed();
}

// ---- 検索(送信したときだけ問い合わせる)
// Nominatim の利用規約: 1秒に1回まで・入力補完は禁止・出典表示が必要 https://operations.osmfoundation.org/policies/nominatim/
let lastSearch = 0;
const SEARCH_CREDIT = '検索: © OpenStreetMap contributors (Nominatim)・国土地理院';
$('search').onsubmit = async (e) => {
  e.preventDefault(); const q = $('q').value.trim(), ul = $('results'); if (!q) return;
  const gap = 1100 - (Date.now() - lastSearch);
  if (gap > 0) await new Promise((r) => setTimeout(r, gap));
  lastSearch = Date.now();
  $('q').blur(); ul.hidden = false; ul.replaceChildren(el('p', { textContent: '検索中' }));
  const c = map.getCenter(), near = (p) => Math.hypot(p.lat - c.lat, (p.lon - c.lng) * .81);
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw 0; return r.json(); };
  const [a, b] = await Promise.allSettled([
    get('https://msearch.gsi.go.jp/address-search/AddressSearch?q=' + encodeURIComponent(q)),
    get('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&countrycodes=jp&accept-language=ja&q=' + encodeURIComponent(q) + `&viewbox=${c.lng - .3},${c.lat + .25},${c.lng + .3},${c.lat - .25}`),
  ]);
  const list = [];
  if (b.status === 'fulfilled') for (const x of b.value) list.push({ name: x.name || x.display_name.split(',')[0], sub: x.display_name.split(', ').slice(1, 5).reverse().join(' '), lat: +x.lat, lon: +x.lon });
  if (a.status === 'fulfilled') for (const x of a.value.slice(0, 200)) list.push({ name: x.properties.title, sub: '', lat: x.geometry.coordinates[1], lon: x.geometry.coordinates[0] });
  const rank = (p) => (p.name === q ? 0 : p.name.includes(q) ? 1 : 2);
  const out = list.sort((p, r) => rank(p) - rank(r) || near(p) - near(r)).filter((p, i, s) => s.findIndex((o) => o.name === p.name && Math.hypot(o.lat - p.lat, o.lon - p.lon) < .002) === i).slice(0, 12);
  const credit = el('p', { className: 'credit', textContent: SEARCH_CREDIT });
  if (!out.length) return ul.replaceChildren(el('p', { textContent: a.status === 'rejected' && b.status === 'rejected' ? '検索サービスに接続できません。地図をタップしても指定できます。' : '見つかりませんでした。住所や別の呼び方を試してください。' }), credit);
  ul.replaceChildren(...out.map((p) => el('li', {}, el('button', { type: 'button', onclick: () => { ul.hidden = true; map.easeTo({ center: [p.lon, p.lat], zoom: 16, animate: !reduce }); openPick(p); } }, p.name, ...(p.sub ? [el('br'), el('small', { textContent: p.sub })] : [])))), credit);
};

// ---- 操作
document.querySelectorAll('[name=mode]').forEach((r) => { r.checked = r.value === S.mode; r.onchange = () => { S.mode = r.value; LS.set('mode', S.mode); changed(); }; });
const av = $('avoid'), avText = () => { $('avoid-t').textContent = S.avoid === 0 ? '避けない' : S.avoid <= 30 ? '弱' : S.avoid <= 70 ? '中' : '強'; };
av.value = S.avoid; avText();
let deb; av.oninput = () => { S.avoid = +av.value; avText(); clearTimeout(deb); deb = setTimeout(() => { LS.set('avoid', S.avoid); changed(); }, 250); };

// ---- 保存・設定
document.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => b.closest('dialog').close());
$('save').onclick = () => { $('name').value = `${S.points.start.name} → ${S.points.goal.name}`.slice(0, 40); $('dlg-save').returnValue = ''; $('dlg-save').showModal(); };
$('dlg-save').onclose = () => {
  if ($('dlg-save').returnValue !== 'ok') return;
  const ok = LS.set('saved', [{ id: Date.now(), name: $('name').value.trim(), points: { ...S.points, start: { ...S.points.start, name: S.points.start.name.replace(/^現在地$/, '保存時の現在地') } }, lock: S.lock, mode: S.mode, avoid: S.avoid }, ...LS.get('saved', [])]);
  status(ok ? '保存しました。右上のメニューから呼び出せます。' : '保存できませんでした。ブラウザの保存領域を確認してください。', !ok);
};
function menu() {
  const list = LS.get('saved', []);
  $('saved').replaceChildren(...(list.length ? list.map((s) => el('li', {},
    el('button', { type: 'button', textContent: s.name, onclick: () => { push(); Object.assign(S, { points: s.points, lock: s.lock, mode: s.mode, avoid: s.avoid }); document.querySelector(`[value=${s.mode}]`).checked = true; av.value = s.avoid; avText(); fitNext = true; $('dlg-menu').close(); closePick(); changed(); } }),
    el('button', { type: 'button', textContent: '削除', ariaLabel: `${s.name}を削除`, onclick: () => { if (confirm(`「${s.name}」を削除しますか?`)) { LS.set('saved', LS.get('saved', []).filter((x) => x.id !== s.id)); menu(); } } }))) : [el('li', { textContent: 'まだありません。' })]));
  const names = LS.get('roadnames', {}), ids = Object.keys(S.overrides);
  $('avoided').replaceChildren(...(ids.length ? ids.map((id) => el('li', {}, el('span', { textContent: names[id] || id }), el('button', { type: 'button', textContent: '解除', onclick: () => { const { [id]: _, ...o } = S.overrides; S.overrides = o; LS.set('overrides', o); menu(); changed(); } }))) : [el('li', { textContent: 'ありません。' })]));
  $('refresh').hidden = !(S.points.start && S.points.goal);
  $('data-at').textContent = S.dataAt ? `今のルートの道路データ: ${new Date(S.dataAt).toLocaleDateString('ja-JP')} 取得` : '';
}
$('menu').onclick = () => { menu(); $('dlg-menu').showModal(); };
$('width').value = S.width; $('width').onchange = () => { const v = +$('width').value; if (v >= 1.2 && v <= 2.5) { S.width = v; LS.set('width', v); changed(); } else $('width').value = S.width; };
$('base').value = S.base; $('base').onchange = () => { S.base = $('base').value; LS.set('base', S.base); for (const b of ['gsi', 'osm']) map.setLayoutProperty(b, 'visibility', b === S.base ? 'visible' : 'none'); };
$('refresh').onclick = () => { $('dlg-menu').close(); changed({ refresh: true }); };
$('clear').onclick = async () => { await call('clear'); $('dlg-menu').close(); status('端末内の道路データを消しました。'); };

// ---- ナビ
const ARROW = {
  left: 'M44 56V30a6 6 0 0 0-6-6H12M24 10 10 24l14 14', right: 'M20 56V30a6 6 0 0 1 6-6h26M40 10l14 14-14 14',
  'slight-left': 'M40 56V38L18 14M18 32V14h18', 'slight-right': 'M24 56V38l22-24M28 14h18v18',
  uturn: 'M46 56V24a13 13 0 0 0-26 0v24M8 36l12 14 12-14', cross: 'M32 58V8M18 22 32 8l14 14M6 38h14M44 38h14',
  via: 'M32 58V34M32 34a13 13 0 1 0-.1 0', arrive: 'M18 58V8l30 11-30 12',
};
const voice = {
  on: true,
  say(t) { if (!this.on || !('speechSynthesis' in window)) return; const u = new SpeechSynthesisUtterance(t); u.lang = 'ja-JP'; const v = speechSynthesis.getVoices().find((x) => x.lang.replace('_', '-') === 'ja-JP'); if (v) u.voice = v; speechSynthesis.speak(u); },
  now(t) { if ('speechSynthesis' in window) speechSynthesis.cancel(); this.say(t); },
};
let wl = null;
const keepAwake = async () => { try { wl = await navigator.wakeLock?.request('screen'); } catch { wl = null; } };
document.addEventListener('visibilitychange', () => { if (S.nav && document.visibilityState === 'visible') keepAwake(); });
$('go').onclick = () => { if (LS.get('safe', false)) startNav(false); else $('dlg-safe').showModal(); };
$('agree').onclick = () => { LS.set('safe', true); $('dlg-safe').close(); startNav(false); };
$('sim').onclick = () => startNav(true);

function startNav(sim) {
  closePick(); endBranch();
  const N = S.nav = { sim, r: S.r, tr: new Tracker(S.r, S.mode), vias: S.points.vias.slice(), busy: false, last: 0 };
  document.body.classList.add('navi'); $('nav').hidden = false; $('stop').textContent = '終了';
  voice.now(sim ? '試走を始めます。' : '案内を始めます。標識を優先してください。'); keepAwake(); set('base', []);
  if (sim) {
    let q = 0; const v = S.mode === 'car' ? 9 : 5;
    N.timer = setInterval(() => { if (document.hidden) return; const [lon, lat] = pointAt(N.r.coords, N.r.cum, q); tick({ lon, lat, acc: 5, heading: null }); q += v; }, 1000);
  } else {
    if (!navigator.geolocation) return gps('この端末では位置情報を使えません');
    N.watch = navigator.geolocation.watchPosition(({ coords: c }) => tick({ lon: c.longitude, lat: c.latitude, acc: c.accuracy, heading: c.speed > 1.5 && c.heading != null && !Number.isNaN(c.heading) ? c.heading : null }),
      (e) => gps(e.code === 1 ? '位置情報が許可されていません' : '現在地を確認中'), { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
    gps('現在地を確認中');
  }
}
const gps = (t) => { $('nd').textContent = ''; $('na').textContent = t; $('nw').textContent = ''; $('arrow').replaceChildren(); };
function tick(p) {
  const N = S.nav; if (!N || N.done) return;
  if (p.acc > 80) return gps('GPSの精度が低いため待っています');
  const u = N.tr.update(p);
  showMe(p.lon, p.lat);
  const brg = p.heading ?? u.brg ?? map.getBearing();
  map.easeTo({ center: [p.lon, p.lat], bearing: brg, pitch: 45, zoom: S.mode === 'car' ? 17 : 17.5, padding: { top: Math.round(innerHeight * .4), bottom: 90, left: 0, right: 0 }, duration: reduce ? 0 : 950, easing: (t) => t });
  $('nr').textContent = '残り ' + fmt(Math.max(0, u.remain)); $('nt').textContent = mins(N.r.time * Math.max(0, u.remain) / N.r.distance);
  if (u.arrived) { N.done = true; gps('目的地に着きました'); arrow('arrive'); voice.now('目的地に到着しました。お疲れさまでした。'); $('stop').textContent = '閉じる'; if (N.watch != null) navigator.geolocation.clearWatch(N.watch); clearInterval(N.timer); return; }
  if (u.off) return reroute(p);
  const m = u.next; arrow(m.type);
  $('nd').textContent = fmt(Math.max(0, u.dist)); $('na').textContent = (m.name && m.type !== 'cross' ? m.name + ' ' : '') + actionText(m).replace(/です$/, '');
  $('nw').textContent = m.big ? '信号なし・大通り注意' : m.signal ? '信号あり' : '';
  u.say.forEach((t) => voice.say(t));
}
function arrow(t) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ARROW[t]); $('arrow').replaceChildren(p); }
async function reroute(p) {
  const N = S.nav; if (N.busy || Date.now() - N.last < 8000) return;
  N.busy = true; N.last = Date.now(); gps('ルートを探し直しています'); voice.now('ルートを外れました。探し直します。');
  N.vias = N.vias.slice(N.tr.passed());
  try {
    const x = await call('route', { ...args(), points: [p, ...N.vias, S.points.goal].map(({ lat, lon }) => ({ lat, lon })), lock: null, compare: false, heading: p.heading });
    if (S.nav !== N) return;
    if (x.error) throw 0;
    N.r = x.main; N.tr = new Tracker(x.main, S.mode); set('route', segLines(x.main)); set('nodes', x.main.nodes.map((n) => point(n.c, { signal: n.signal, warn: !!n.warn })));
    voice.say('新しいルートで案内します。');
  } catch { if (S.nav === N) { gps('探し直せませんでした。元のルートに戻ると再開します'); N.tr.started = false; } } finally { N.busy = false; }
}
$('mute').onclick = () => { voice.on = !voice.on; if (!voice.on && 'speechSynthesis' in window) speechSynthesis.cancel(); $('mute').textContent = voice.on ? '音声 入' : '音声 切'; $('mute').setAttribute('aria-pressed', String(!voice.on)); };
$('stop').onclick = () => {
  const N = S.nav; S.nav = null; clearInterval(N.timer); if (N.watch != null) navigator.geolocation.clearWatch(N.watch);
  if ('speechSynthesis' in window) speechSynthesis.cancel(); wl?.release().catch(() => {}); wl = null;
  document.body.classList.remove('navi'); $('nav').hidden = true; map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); map.jumpTo({ pitch: 0, bearing: 0 });
  fitNext = true; changed();
};

drawPoints();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
