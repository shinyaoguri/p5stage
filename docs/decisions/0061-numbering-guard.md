# 0061: ADR・マイグレーションの番号の重複は、main が進んだ時点で重複した PR の auto-merge を外して止める

## 状態

採用 (2026-12-07)。#378 で決めた。前提の「リポジトリは個人のアカウントのまま」は #381 で決めた。
**ADR 0094 で置き換えた** (#611)。番号に限っていた突き合わせを、main が進んだ時点で開いている PR を
新しい main と合わせて verify の決定論的な検査ごと回し直す仕組み (`merge-recheck`) へ一般化し、
`numbering-guard` ワークフローと `scripts/check-pr-numbering.mjs` は廃止した。

## 文脈

ADR (`docs/decisions/NNNN-*.md`) と D1 マイグレーション (`apps/web/migrations/NNNN_*.sql`) は
連番で積む。並行する PR がそれぞれ「次の番号」を取ると、各 PR の CI はその時点の main とマージした状態で
走るので、どちらも green になり、auto-merge で両方 main に入る (#357/#370、#377/#374 で続けて起きた)。
番号の重複は、ファイル名が違うので git の衝突にならず、GitHub も Auto-fix も止めない。

main への push の `check:numbering` で検知はできるが、落ちると `deploy` が止まり、振り直す PR が
入るまで本番へ出せない。マイグレーションの番号が重複すると D1 に適用する順序が意図とずれる
(本番へ出る前に `deploy` が止まるので、適用まではされない)。

選択肢は次のとおりだった。

- **merge queue**: マージの直前に「その時点の main + PR」で `ci-gate` を回せる。ただし
  Organization のリポジトリでしか使えない。個人のアカウントのまま続けると #381 で決めたので選べない
- **strict (Require branches to be up to date)**: 重複は完全に防げるが、main が進むたびに
  番号に関係しない PR まで auto-merge が止まる。`GITHUB_TOKEN` でブランチを更新しても CI が
  起動しないので、更新し直す手間が並行する PR の数だけ掛かる
- **番号の付け方を変える (タイムスタンプなど)**: マイグレーションなら成り立つが、ADR は
  「ADR NNNN」の形で文中から参照しているので読みやすさを損なう

## 決定

1. **main に番号付きのファイルが入るたびに、開いている PR を新しい main と突き合わせる。**
   `numbering-guard` ワークフローが `docs/decisions/**`・`apps/web/migrations/**` への main の
   push で走り、`scripts/check-pr-numbering.mjs` が各 PR の変更ファイル (PR files API) を
   main のファイル名と合わせ、`check-numbering.mjs` と同じ規則で重複を探す。PR が足した
   ファイルを含む重複だけを数える (main 側だけの既存の重複は PR の責任にしない)
2. **番号が重複した PR だけ auto-merge を外し、直し方をコメントする。** auto-merge は今までどおり
   既定の方法で掛け、番号に関係しない PR には何もしない。コメントには head SHA を記し、
   同じ head への指摘は繰り返さない。振り直して push すれば auto-merge を掛け直せる
3. **ワークフローは required にせず、重複を見つけても落ちない。** required check は `ci-gate`
   1 本のまま。役割は処置 (auto-merge を外す・コメント) で、main を赤くすることではない
4. **自動で振り直すことはしない。** CI を起動する push には `GITHUB_TOKEN` 以外 (GitHub App など) の
   トークンが要り、ADR の本文中の参照を機械的に書き換えると誤る恐れがある

防げないのは、片方がマージされてからこの検査が終わるまでの十数秒のうちに、もう片方の CI が
終わってマージされる場合だけ。そのときは今までどおり main の `check:numbering` が落ち、`deploy` が
止まるので、本番には出ない。

## 関係する ADR

- ADR 0054 (PR は必ず Issue に紐づけ、紐づかない PR を `ci-gate` で止める): 矛盾しない —
  required check を `ci-gate` 1 本に保つ方針どおり、このガードは required にしない
- ADR 0022 (リポジトリを公開する): 矛盾しない — public なので Actions の実行は無料で、main が
  進むたびに走らせても費用は掛からない。fork の PR も files API で読める
- 「番号」「auto-merge」「ruleset」「マージ」: ほかに同じ論点の ADR は無い (0028 の「番号」は
  ポインタの世代番号で別の話)

## 影響

- 番号が重複した PR は auto-merge が外れ、コメントが付く。PR を出したセッションか人が振り直す
- ruleset は変えない (strict は false のまま)
- 協力者が増えて Organization へ移したときは、merge queue に置き換えることを考え直す (#381)
