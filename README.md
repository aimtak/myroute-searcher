# お気に入りルート

一方通行を守りつつ、大通りを避けて裏道をつなぐルート作成・音声ナビ。車と自転車に対応。個人が非営利で使うことを前提にしています。

## 安全と免責
- **現地の標識が最優先です。** 一方通行・通行止め・右左折禁止のデータには抜けや古い情報があります。
- 運転中にスマホを手に持ったり、画面を注視したりしないでください(道路交通法違反です)。
- このアプリは現状のまま提供され、案内の正確さや結果について保証しません。

## 公開する(GitHub Pages)
Settings → Pages → Source を「Deploy from a branch」、Branch を `main` / `(root)` にして保存。数分後に表示される URL をスマホで開き、共有メニューから「ホーム画面に追加」。

## 手元で動かす
`npm start` → http://localhost:8080 / テストは `npm test`(Node 22 で確認。追加インストール不要)

## 更新するとき
`sw.js` の `V` の番号を上げる。設計と法務面の確認は [docs/DESIGN.md](docs/DESIGN.md)。

## 使っている外部サービスと送られる情報
| サービス | 送られるもの | 利用条件 |
|---|---|---|
| Overpass API(private.coffee、予備に overpass-api.de) | ルート周辺の範囲 | https://overpass.private.coffee/ ・ https://dev.overpass-api.de/overpass-doc/en/preface/commons.html |
| Nominatim | 検索した語句と地図の表示範囲 | https://operations.osmfoundation.org/policies/nominatim/ |
| 国土地理院 住所検索 | 検索した語句 | 地理院地図向けの機能で、提供継続の保証なし |
| 地理院タイル / OSM タイル | 表示している範囲 | https://maps.gsi.go.jp/development/ichiran.html ・ https://operations.osmfoundation.org/policies/tiles/ |

現在地の履歴、保存したルート、避ける道の設定は端末の中だけに保存します。

多くの人に配る場合は、公開サーバーではなく自前の道路データ配信と検索に切り替えてください(各サービスの利用条件が想定する範囲を超えます)。

## 出典・ライセンス
- 道路データ・検索: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)(ODbL 1.0)。`test/real-oneway.test.mjs` の試験データも同じ。
- 地図: [地理院タイル](https://maps.gsi.go.jp/development/ichiran.html) / OpenStreetMap
- 地図表示: MapLibre GL JS(BSD 3条項、`vendor/maplibre-LICENSE.txt`)
- このリポジトリ自体のコードにはライセンスを付けていません(他人による再利用は許諾していない状態です)。
