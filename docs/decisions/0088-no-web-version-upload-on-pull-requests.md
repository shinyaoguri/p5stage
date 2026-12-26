# 0088: PR の CI で web の版を上げず、`wrangler deploy --dry-run` で確かめる

## 状態

採用 (2026-12-10)。#347 で決めた (Issue の棚卸しの議論 — 2026-12-08 のコメント)。

## 文脈

PR の CI (`ci.yml` の `verify` ジョブ終盤) は、両 Worker の版を PR ごとに `wrangler versions upload`
で上げていた (ADR 0006。本番のトラフィックは切り替えない)。web (`p5stage-web`) については次の
食い違いが起きていた。

- **Cloudflare 上の「最新の版」がいつも未マージの PR のコードになる。** `wrangler secret put` は
  最新の版を基に版を作ってデプロイするので「latest version … isn't currently deployed」で拒まれ、
  「main の最新の `deploy` ジョブを再実行して版をそろえ、すぐ `secret put`」という回り道が要った (#243)
- Worker の版の一覧が PR の版で埋まり、本番に出た版を探しにくい
- web にはプレビュー URL が出ない (Durable Object を持つ Worker に Cloudflare は発行しない —
  ADR 0017 の申し送り)。版を上げて得ていたのは「本番の設定でまとめられ、アップロードが通るか」の
  確かめだけだった
- Durable Object の migration がある PR は `versions upload` が code 10211 で通らず、CI はこの
  コードに限って skip 扱いにし、PR へお知らせを出していた (ADR 0017 の影響)

## 決定

1. **web は PR の CI で `wrangler versions upload` をやめ、`wrangler deploy --dry-run` に替える。**
   dry-run は、アダプタが `wrangler.jsonc` から生成した設定 (`dist/server/wrangler.json`) を wrangler が
   読めて、アップロードする中身をまとめられるか (大きさもログに出る) までを確かめる。版を作らないので、
   Cloudflare の最新の版はいつも main の `deploy` が出した本番の版にそろい、`wrangler secret put` が
   そのまま通る
2. **DO の migration がある PR の code 10211 を skip する処理と、PR へのお知らせを消す。** 版を
   上げないので、この失敗そのものが起きない
3. **preview (実行環境) は `versions upload` を残す。** DO を持たずプレビュー URL が出る。PR の
   コメントに URL を載せ、上がったことを確かめる用途は変わらない
4. dry-run はシークレットを使わないので、fork からの PR でも走らせる (preview のアップロードは
   これまでどおり同一リポジトリの PR だけ)

`ci.yml` と `docs/operations.md` (「デプロイの流れ」と「secret を入れる・替える」) を同じ変更で
そろえる。

## 影響

- dry-run はアップロードしないので、**Cloudflare の API 側でしか分からない失敗** (Worker の大きさの
  上限・バインディング先の実在・DO のクラスの export 漏れなど) は PR では見えなくなり、main への
  `deploy` で初めて出る。web にはプレビュー URL が無く、アップロードが通っても画面は確かめられなかった
  ので、失うのはこの種の失敗の早期検出。
- **その失敗が main で出ると、本番が食い違った形で残る。** main の `deploy` は preview → D1 の
  マイグレーション → web の順に出すので、web だけが拒まれると、新しい preview と新しい D1 のスキーマに
  古い web が載った状態になる (それまでは PR の `versions upload` が先に拒んでいた)。気付いたら
  原因を直して main に出し直す。dry-run の出力の大きさで上限の手前で止めるなど、早期に拾う手当ては
  要るとなったら別に足す
- `secret put` の手順は 1 行になった。最新の版が本番と食い違ったとき (手で `versions upload`
  した場合など) の回り道は、例外の手順として `docs/operations.md` に残す
- PR の「🚀 Preview Deployment」のコメントは preview の URL と、web の版を上げない旨だけになる

## 関係する ADR

- ADR 0006 (配信基盤は Workers。デプロイは `wrangler deploy`、PR は `wrangler versions upload`):
  web の PR について覆す — 版を上げても確かめられるのはまとめられるかだけで、最新の版が本番と
  食い違う害の方が大きい。preview の PR は `versions upload` のまま (ADR 0006 に追記で印を付けた)
- ADR 0017 影響 (新しい DO を入れる PR は版を上げられず、CI は code 10211 に限って skip 扱い):
  覆す — web の版を上げないので skip の扱いごと要らなくなった。プレビュー URL が出ないことは
  そのまま (ADR 0017 に追記で印を付けた)
- ADR 0007 (実行 iframe は別オリジン。`frame-ancestors`): 矛盾しない — preview に渡す本体の
  オリジン (`PUBLIC_WEB_ORIGIN`) は従来どおり web のプレビュー URL の名前
- ADR 0022 (fork からの PR はプレビューデプロイから外す): 矛盾しない — 外すのはシークレットを
  使う preview のアップロードで、シークレットを使わない dry-run は fork でも走らせる

## 追記 (2026-12-26): 決定 3 を覆した (ADR 1289)

preview の `versions upload` と「🚀 Preview Deployment」のコメントもやめた。決定 1・2・4 はそのまま。
