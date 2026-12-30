// 実在の道路4本の形とタグ(OpenStreetMap、2026-12-30 取得)を、位置だけ東京駅付近へ平行移動した試験データ。
// © OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright (100件未満の抜粋)
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph } from '../js/graph.js';
import { route } from '../js/router.js';
import { describe } from '../js/guide.js';
const N = {
  1935485268: [35.6809810, 139.7661379], 12175952808: [35.6810047, 139.7662782], 12175964121: [35.6810216, 139.7663783], 1219305228: [35.6810213, 139.7664218],
  12175964123: [35.6810096, 139.7664548], 12175964122: [35.6809422, 139.7666090], 1219305292: [35.6809256, 139.7666224], 12175964124: [35.6809073, 139.7666218], 12473076319: [35.6808141, 139.7665601],
  1939452911: [35.6809599, 139.7667329], 1935517134: [35.6810522, 139.7670578], 1935517135: [35.6810563, 139.7671050], 1219305370: [35.6810509, 139.7671365], 1000811715: [35.6809566, 139.7673487], 1000811720: [35.6805575, 139.7683323],
};
const way = (id, nd, t) => ({ id, nd, g: nd.flatMap((n) => N[n]), t });
const raw = { nodes: [], rels: [], ways: [
  way(1315511353, [1935485268, 12175952808], { highway: 'unclassified', oneway: 'yes' }),
  way(105892967, [12175952808, 12175964121, 1219305228, 12175964123, 12175964122, 1219305292, 12175964124, 12473076319], { highway: 'unclassified', oneway: 'yes' }),
  way(183184029, [1219305292, 1939452911, 1935517134], { highway: 'unclassified', oneway: 'yes' }),
  way(183184043, [1000811720, 1000811715, 1219305370, 1935517135, 1935517134], { highway: 'tertiary' }),
] };
const P = (n) => ({ lat: N[n][0], lon: N[n][1] });
test('実在の一方通行の形状: 順方向は通れ、逆方向には案内しない', () => {
  for (const mode of ['car', 'bicycle']) {
    const g = buildGraph(raw, mode);
    const r = route(g, { points: [P(12175964121), P(1000811715)], avoid: .6 });
    const d = describe(g, r);
    assert.ok(d.distance > 80 && d.distance < 120, String(d.distance));
    assert.equal(route(g, { points: [P(1000811715), P(12175964121)], avoid: .6 }).error, 'unreachable');
  }
});
