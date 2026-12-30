// テスト用の架空の街を Overpass と同じ形式で作る
export function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
export function city({ n = 40, m = 40, lat = 35.67, lon = 139.70, step = 60, seed = 1, big = 10, onewayRate = 0.3, drop = 0.12 } = {}) {
  const r = rng(seed), dy = step / 111195, dx = step / (111195 * Math.cos(lat * Math.PI / 180));
  const id = (i, j) => 1000000 + i * 10000 + j, els = [], isBig = (k) => k % big === Math.floor(big / 2);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const e = { type: 'node', id: id(i, j), lat: +(lat + i * dy + (r() - .5) * dy * .3).toFixed(7), lon: +(lon + j * dx + (r() - .5) * dx * .3).toFixed(7) };
    if (isBig(i) && isBig(j)) e.tags = { highway: 'traffic_signals' };
    else if ((isBig(i) || isBig(j)) && r() < .15) e.tags = { highway: 'traffic_signals' };
    els.push(e);
  }
  let w = 1;
  const add = (a, b, k) => {
    if (isBig(k)) { els.push({ type: 'way', id: w++, nodes: [a, b], tags: { highway: k % (2 * big) < big ? 'primary' : 'secondary', name: `大通り${k}` } }); return; }
    if (r() < drop) return;
    const tags = { highway: r() < .1 ? 'service' : 'residential' };
    if (tags.highway === 'service') tags.service = 'alley';
    const o = r(); if (o < onewayRate / 2) tags.oneway = 'yes'; else if (o < onewayRate) tags.oneway = '-1';
    if (tags.oneway && r() < .5) tags['oneway:bicycle'] = 'no';
    els.push({ type: 'way', id: w++, nodes: [a, b], tags });
  };
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { if (j + 1 < m) add(id(i, j), id(i, j + 1), i); if (i + 1 < n) add(id(i, j), id(i + 1, j), j); }
  return { elements: els, id, at: (i, j) => els[i * m + j] };
}
export function raw(json) {
  const pos = new Map(json.elements.filter((e) => e.type === 'node').map((e) => [e.id, e]));
  return {
    ways: json.elements.filter((e) => e.type === 'way').map((e) => ({ id: e.id, nd: e.nodes, g: e.nodes.flatMap((n) => [pos.get(n).lat, pos.get(n).lon]), t: e.tags })),
    nodes: [...pos.values()].filter((e) => e.tags).map((e) => ({ id: e.id, lat: e.lat, lon: e.lon, t: e.tags })),
    rels: json.elements.filter((e) => e.type === 'relation').map((e) => ({ id: e.id, t: e.tags, m: e.members })),
  };
}
