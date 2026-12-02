# 0033: いいねは D1 に行で持ち、閲覧数は Analytics Engine に書いて日次で D1 へ畳む

## 状態

採用 (2026-12-02) — **設計の方針のみ。実装は v2 で #201 に積む**。表示の方針
(リアクションの種類・閲覧数を誰に見せるか・いいねした人の一覧) は #201 で決める。
どれに決まってもこの ADR の仕組みは変わらない。

## 文脈

他人の作品に「いいね」を付けたい、SNS のように閲覧数 (インプレッション) を数えたい、
という要望がある。要件 §4 は「いいね・コメント・フォローなどのコミュニティ機能」を
v2 に置き、「設計で妨げない」としている。

いいねと閲覧数は、同じ「反応の数」に見えて性質が違う。

| | いいね | 閲覧数 |
|---|---|---|
| 誰がしたかが要るか | 要る (取り消し・二重押しの防止・「いいねした作品」) | 要らない (数だけ) |
| 頻度 | 低い (ログインした人が意図して押す) | 高い (ページを開くたび) |
| 起きる経路 | 書き込みの API | 閲覧の経路 |

閲覧の経路には既に強い制約がある。

- **作品ページと一覧は共有キャッシュに載せる前提で作っている** (ADR 0011。公開作品は
  `s-maxage=60`)。HTML は誰に対しても同じで、使い回される。ページを描くときに数える
  作りは、キャッシュが効くほど数え漏れる
- **閲覧の経路で D1 に書かない** (ADR 0025 の決定 3)。閲覧数が要るなら Workers
  Analytics Engine を別途検討する、と先送りしていた。この ADR がその検討になる

## 決定

### 1. いいねは D1 に行で持ち、件数はキャッシュ列に数え直して持つ

```sql
CREATE TABLE sketch_reactions (
  sketch_id TEXT NOT NULL REFERENCES sketches(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('like')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (sketch_id, user_id, kind)
) STRICT;
CREATE INDEX sketch_reactions_user ON sketch_reactions (user_id, created_at DESC);
ALTER TABLE sketches ADD COLUMN like_count INTEGER NOT NULL DEFAULT 0;
```

- **種類は `kind` 列で持つ。** 絵文字のリアクションを足すときは CHECK を広げる
  migration だけで済む。最初の種類を 1 つにするか複数にするかは #201 で決める
- **件数は差分で足し引きせず、数え直す。** `INSERT OR IGNORE` (外すときは `DELETE`) と
  `UPDATE sketches SET like_count = (SELECT COUNT(*) …)` を 1 回の D1 batch で書く。
  二重押し・取り消しの競合・ユーザーの退会で行が消えても件数がずれない。一覧で
  `COUNT(*)` を作品ごとに引かずに済む
- **押せるのはログインした人だけ。** 自分の作品・削除済み (墓石。ADR 0026) の作品・
  凍結した作品には押せない
- **限定公開の作品は「いいねした作品」の一覧に出さない。** 限定公開を守っているのは
  ID の推測困難性だけ (migration 0002) で、一覧に出せば URL が漏れる。作品ごとの
  「いいねした人」の一覧を出す場合も、公開作品に限る
- **押す頻度は Workers の rate limiting binding で抑える。** 認証が GitHub だけなので
  捨てアカウントでの水増しには元から手間がかかる。それ以上の対策は必要になってから

### 2. キャッシュするページには件数だけを載せる

作品ページの HTML には件数を載せる。最大 60 秒古くなるが、件数としては困らない。
**「自分が押したか」はキャッシュする HTML に載せない。** 人ごとに違う値をエッジに
載せると他人に配られる。作者向けの操作 (`src/scripts/sketch/sketch-actions.ts`) と
同じく、HTML は誰に対しても同じままにしてクライアントが足す。状態は
`Cache-Control: no-store` の API で引き、押したときは
応答を待たずに表示を先に変える (失敗したら戻す)。

### 3. 閲覧数は「作品が動いた」ことをクライアントが知らせる

サーバの配信で数えず、作品が実際に数秒動いたら作品ページが
`navigator.sendBeacon('/api/sketches/:id/view')` を送る。

- **キャッシュされたページでも数えられる。** beacon の API はキャッシュしないので、
  毎回 Worker に届く
- **数えるものが「開いた」ではなく「動いた」になる。** JS を実行しないクローラは
  ほぼ数えずに済む。作品を見せるサービスとしても、こちらの方が意味のある数になる
- **作者本人の閲覧は数えない**

### 4. 閲覧は Workers Analytics Engine に書き、日次 Cron で D1 へ畳む

beacon を受けた Worker は `writeDataPoint` で Analytics Engine (AE) に 1 点書き、
D1 には触れない。AE への書き込みは応答を待たないので、beacon の API は軽いまま。

- **index は作品 ID。** AE はデータが多い index から間引いて保存し、各行に
  `_sample_interval` (間引きの逆数) を持つ。件数は `count()` ではなく
  `sum(_sample_interval)` で数える
- **同じ人の重複は 2 段で抑える。** クライアントは sessionStorage に「今日この作品を
  数えた」を残して二度送らない。サーバは IP と User-Agent に日ごとの salt を混ぜた
  ハッシュを blob に書く。生の IP は残さない。**ただし AE で正確に数えられる
  重複除去は index の列だけ**なので、ハッシュによる除去はおおよその値として扱う。
  厳密な「ユニーク閲覧者数」は約束しない
- **集計は既存の日次 Cron (`src/worker.ts`) で行う。** AE の SQL API で前日分を
  作品ごとに数え、D1 の `sketch_daily_views (sketch_id, day, views)` と
  `sketches.view_count` に書く。表示は D1 だけを読むので、閲覧数は最大 1 日遅れる
- **AE のデータは 3 か月で消える。** 推移を長く残すのは D1 の `sketch_daily_views` の
  役目になる。行は「閲覧のあった作品 × 日」だけなので、作品数に比べて小さい
- **SQL API にはアカウントの API トークン (Account Analytics の Read) が要る。** Worker の
  secret として持つ。秘密を 1 つ増やすことになる

閲覧数を誰に見せるか (全員か、作者だけか) は #201 で決める。どちらでも集計は同じ。

### 5. 人気順は日次で計算したスコアで並べる

日次 Cron が `sketches.trending_score` を計算し、`(visibility, trending_score DESC)` の
インデックスで引く。スコアはいいね数と閲覧数を経過時間で減衰させた値
(例: `(likes + views / 50) / (経過時間 + 2) ^ 1.5`) とし、係数は数字が揃ってから合わせる。
要求のたびに計算しないので、一覧のエッジキャッシュとも食い合わない。

## 検討して採らなかった案

- **閲覧のたびに D1 に書く。** ADR 0025 の決定 3 に反する。ページを描くときに書くなら、
  キャッシュが効いた閲覧はどのみち数え漏れる
- **作品ごとの Durable Object で数える。** 作品ごとの DO は既にある (ライブ同期。
  ADR 0017) が、閲覧のたびに DO を起こすと休止 (hibernation) で抑えている費用が
  閲覧数に比例して増える
- **外部の計測サービス (Cloudflare Web Analytics を含む JS ビーコン) を使う。**
  閲覧者のブラウザに計測用のスクリプトを読ませることになり、作品単位の数を
  アプリから引くのにも向かない (ADR 0025 で退けた理由と同じ)
- **いいねの件数を毎回 `COUNT(*)` で数える。** 一覧の作品ごとに集計が走る。行の追加と
  同じ batch で数え直す方が安く、ずれも生まない

## 影響

- migration が増える (`sketch_reactions`・`sketches.like_count`・`view_count`・
  `trending_score`・`sketch_daily_views`)
- `wrangler.jsonc` に AE の binding と rate limiting の binding、secret に AE の
  SQL API のトークンが増える。E2E では AE と SQL API を差し替える必要がある
  (GitHub を差し替えたのと同じ形。ADR 0013)
- 日次 Cron の仕事が増える (AE の集計・スコアの計算)。孤児の回収より先に走らせる
- ユーザーの退会・作品の削除のときに `sketch_reactions` の行を消し、件数を数え直す
- フォーク数は系譜 (ADR 0018) から追加の記録なしで出せるので、反応の数として並べて
  見せられる
