import test from 'node:test';
import assert from 'node:assert/strict';
import { planCells, rects, split, merge, download, query, cellOf, CELL } from '../js/data.js';
import { city, raw } from './city.mjs';

test('区画: 地点を必ず含み、長方形は過不足なく覆う', () => {
  const p = [{ lat: 35.68, lon: 139.71 }, { lat: 35.60, lon: 139.70 }], ks = planCells(p);
  for (const q of p) assert.ok(ks.includes(cellOf(q.lat, q.lon).join('_')));
  const area = rects(ks).reduce((s, r) => s + (r[2] - r[0]) * (r[3] - r[1]), 0) / (CELL.lat * CELL.lon);
  assert.ok(Math.abs(area - ks.length) < 1e-6);
  assert.match(query(ks), /oneway|highway/);
});
test('区画に分けて戻しても、道が欠けも重複もしない', () => {
  const j = city({ n: 60, m: 60, lat: 35.67, lon: 139.70 }), ks = planCells([{ lat: 35.67, lon: 139.7 }, { lat: 35.70, lon: 139.74 }, { lat: 35.67, lon: 139.74 }, { lat: 35.70, lon: 139.7 }]);
  const m = merge(Object.values(split(j, ks))), r = raw(j);
  assert.deepEqual(m.ways.map((w) => w.id).sort((a, b) => a - b), r.ways.map((w) => w.id).sort((a, b) => a - b));
  assert.equal(m.nodes.length, r.nodes.length);
});
test('混雑時: 200 で返るエラー文書や remark を成功扱いせず、別サーバーで再試行', async () => {
  const bodies = ['<html>Error: too busy</html>', '{"elements":[],"remark":"runtime error: timed out"}', '{"elements":[{"type":"node"}]}'], used = [];
  const fetchFn = async (u) => { used.push(u); return { ok: true, text: async () => bodies[used.length - 1] }; };
  const waits = [];
  const r = await download(['1788_5584'], ['a', 'b'], { fetchFn, sleepFn: async (ms) => waits.push(ms) });
  assert.equal(r.elements.length, 1); assert.deepEqual(used, ['a', 'b', 'a']);
  assert.ok(waits.every((w) => w >= 15000), String(waits));          // 混雑の直後に再送しない
  const many = []; const busy = async (u) => { many.push(u); return { ok: false, status: 429, headers: { get: () => '60' }, text: async () => '' }; };
  const w2 = [];
  await assert.rejects(download(['1788_5584'], ['a'], { fetchFn: busy, sleepFn: async (ms) => w2.push(ms) }), /429/);
  assert.equal(many.length, 3); assert.ok(w2.every((w) => w >= 60000));   // Retry-After に従い、最大3回で止める
});
test('遮断を告げたサーバーには二度と送らない', async () => {
  const used = [];
  const fetchFn = async (u) => { used.push(u); return { ok: true, text: async () => (u === 'a' ? 'Error: Your address is blocked for 24 hours' : '{"elements":[]}') }; };
  await download(['1788_5584'], ['a', 'b'], { fetchFn, sleepFn: async () => {} });
  assert.deepEqual(used, ['a', 'b']);
});
