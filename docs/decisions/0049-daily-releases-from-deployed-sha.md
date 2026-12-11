# 0049: 版は日次で「本番に出た SHA」にだけタグを打ち、GitHub Release で表す

## 状態

採用 (2026-12-07)。#281 で決めた。決定 1 (どの run を「本番に出た」とみるか) は 2026-12-11 の追記 (#667) で改めた。

## 文脈

main への merge ごとに CI / Deploy の `deploy` ジョブが `wrangler deploy` で本番へ出しているが、
「いつ・どの SHA が本番に出たか」の記録がどこにも残らなかった。タグも GitHub Release も無く、
`package.json` の version (`0.0.0` / `0.1.0`) も使われていない。障害の調査や巻き戻しで
起点にできる目印が無く、利用者向けの変更履歴を示す場所も無い。

[mokume](https://github.com/mokume-metal/mokume) は、版をタグと Release だけで表し、日次に
自動で出し、上げ幅を squash したコミットの題から決めている (`.github/workflows/release.yml` と
`scripts/release.py`)。p5stage も必須チェックが `ci-gate` 1 本で、mokume が避けた問題
(Actions の既定のトークンで作った PR では必須チェックが走らない) がそのまま起きる。

## 決定

1. **タグは「本番に出た SHA」にだけ打つ。** 日次のリリース (`.github/workflows/release.yml`) は、
   main への push の CI run を新しい順に見て、`deploy` ジョブが成功した最初の run の SHA を選ぶ。
   main の先端には打たない。「タグ = 本番にあった状態」が成り立つ
2. **版は日次の semver (`v0.x.y`) で、merge ごとには打たない。** 上げ幅は前の版から本番の SHA
   までの squash の題 (Conventional Commits) で決める。0.x の間は `!` (破壊的変更) と `feat` で
   minor、`fix` と `perf` で patch。どれも無い日は見送る (中身の無い版を作らない)。1.0 は人が
   決めて出す。前の版より古い SHA が本番にある (巻き戻した) 日も見送る — 版は前へしか進めない
3. **リリースはリポジトリのファイルを変えない。** version の書き換えも `CHANGELOG.md` も作らない。
   ノートの置き場は Releases で足り、ファイルにも書くと二重管理になる
4. **ノートは当面 PR の題から組む** (`scripts/release.mjs`)。「破壊的変更 / 新機能 / 修正 / 性能」に
   分けて題を並べ (末尾の `(#N)` が PR へのリンクになる)、残りは件数と compare のリンクにする
5. **Cloudflare の版とつなぐ。** `deploy` の `wrangler deploy` に `--message <SHA>` を付け、Worker の
   各 version に SHA を残す。「タグ → SHA → Cloudflare の version」と辿れ、`wrangler rollback` の
   対象を特定できる
6. **運用** — 急ぎは PR に `release:now` ラベルを付けて merge する (deploy まで終わった CI の完了を
   起点に、その場で出す。merge の時点ではまだ本番に出ていないので `pull_request: closed` は
   使わない)。版を出すジョブは concurrency で 1 本ずつ並べる。cron の分は 0 から外す。
   `contents: write` はタグと Release を作るジョブだけに持たせる

## 影響

- 初回は日次の cron が `v0.1.0` を出す (タグが無いときは `v0.0.0` を起点に同じ規則で決める)。
  手でタグを打ったり Release を作ったりしない
- `deploy` が失敗した日・走っている途中は、前に本番へ出た SHA が対象になる。同じ SHA に 2 度は
  打たない (前の版から変更が無いので見送られる)
- 版は「その日の最後の本番」を 1 つ表すだけで、日中に出た途中の SHA にはタグが残らない。途中の
  SHA は Cloudflare の version の message と CI の run で辿る
- 題の形 (Conventional Commits) が版の上げ幅を決めるようになる。形は PR の CI
  (`scripts/check-pr-title.sh`) がすでに検査している

## 検討して採らなかった案

- **merge ごとにタグを打つ** — 版が日に何本も増え、利用者向けの区切りとして読めない。障害の
  起点としての「何が本番に出たか」は、Cloudflare の version の message (SHA) で merge 単位でも辿れる
- **`CHANGELOG.md` をコミットする** — main へ入れるには PR が要り、既定のトークンで作った PR では
  必須チェックが走らない。迂回する仕組みはリリースのたびに壊れる場所を増やす
- **`changelog.d/` の断片 (1 変更 1 ファイル) からノートを組む** — 利用者向けの文面が要るように
  なった時点で入れる (サイト内の更新履歴ページなど)。困った実例が出てから仕組みを足す
- **Release のノートに PR の画面の証跡 (Gyazo) を並べる** — 後から足せるので範囲外にした (#281)

## 追記 (2026-12-11): 「本番に出た」はジョブの成功ではなく本体のステップの成功で見る (#667)

決定 1 は「`deploy` ジョブが成功した最初の run」を選んでいたが、`deploy` ジョブは Cloudflare の
資格情報が無いと何も出さずに (以降のステップを skipped にして) success で終わる。この run が
最新だと、本番で 1 度も動いていない SHA に版を打ち、「タグ = 本番にあった状態」が崩れる。

**選ぶのは、`deploy` ジョブが成功し、かつ本体を出すステップ (`web (本体) をデプロイ`) が success で
終わった最初の run の SHA とする。** preview はそれより前のステップで出るので、本体のステップが
通っていれば両方の Worker が出ている。資格情報が無くて飛ばした run は数えず、その前に実際に出した
run の SHA を選ぶ。直近 30 本に 1 本も無ければ版を出さない。選び方は `scripts/release.mjs` の
`deployed-sha` に移し (ワークフローの jq から外した)、ジョブとステップの名前が `ci.yml` と
揃っていることをテストが見る。

反映を別に記録する (デプロイ後に SHA をファイルや変数へ書いて読む) 案は採らなかった。記録の
置き場が増え、書いた後に落ちた・書けなかった場合の食い違いを別に扱う必要が出る。CI の run と
ステップの結論はすでに GitHub に残っていて、それを読めば足りる。

## 関係する ADR

- ADR 0017 (DO のライフサイクルの変更をまたぐロールバックはできない): 矛盾しない — 版は巻き戻しの
  起点の目印を残すだけで、巻き戻せる範囲は変えない。決定 2 で、巻き戻した日は版を出さない
- ADR 0022 (公開化。Cloudflare と Gyazo の資格情報は未設定なら黙ってスキップ): 矛盾しない —
  リリースが使うのは Actions の既定のトークンだけで、新しい secret は要らない
- ADR 0047 (日次 Cron の予算): 矛盾しない — あちらは Worker の Cron で、こちらは GitHub Actions の
  schedule。互いの枠を使わない
- ADR 0105 (D1 のマイグレーションに失敗したら本体を出さずに deploy を落とす): 矛盾しない —
  マイグレーションで落ちた run は本体のステップまで進まないので、上の追記の選び方でも対象から外れる
- 「リリース」「バージョン」: ほかに当たる ADR は無し
