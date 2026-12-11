# 0100: dependabot の minor / patch の PR は、CI が通れば人を待たずに入れる

## 状態

採用 (2026-12-11)。#604 で決めた。

## 文脈

dependabot の PR に auto-merge を掛ける仕組みが無く、CI が green でも開いたまま残っていた。
#431 (`minor-and-patch` グループ) は 12-09 から `ci-gate` が success のまま放置され、次の週の
#629 に置き換わって閉じた。`ci-gate` は dependabot の PR を Issue の紐づけの検査から外している
(ADR 0054) ので、通す仕組みはある。足りないのは「通ったら入れる」印だけだった。

人の PR は書いた側が `gh pr merge --auto --squash` を掛けて CI を待つ (docs/development.md
「マージ運用」)。dependabot の PR には掛ける人が居ないので、ワークフローで掛ける。

決めるべきは 3 点 — どの範囲を自動で入れるか / どう安全に掛けるか / 掛けたマージが何を起こさないか。

## 決定

1. **minor / patch は自動で入れ、major は人が見る。** `dependabot/fetch-metadata` が返す
   `update-type` が `version-update:semver-minor` / `semver-patch` のときだけ掛ける。グループの PR
   では含まれる更新のうちいちばん大きい種類が返るので、1 件でも major が混ざれば PR ごと人が見る。
   種類が分からない更新も人が見る。掛かったまま major などに入れ替わった PR は auto-merge を外す
2. **検査は省かない。** 入るかどうかは人の PR と同じく required check の `ci-gate` (verify・e2e) が
   決める。ワークフローは auto-merge を掛けるだけで、承認もマージもしない。依存の更新で壊れるもの
   (型・ビルド・実ブラウザでの実行) は CI が見ている範囲で、minor / patch ではそれ以上の目視を
   していなかった
3. **`pull_request_target` で、PR のコードを動かさない。** dependabot が起こした `pull_request` の
   回は `GITHUB_TOKEN` が読み取り専用になるため、base (main) の定義で走る `pull_request_target` を使う。
   この形は書き込みのトークンを持つので、PR のコードを checkout しない。読むのは GitHub が持つ
   メタデータだけ。走るのは PR の作者と回を起こした者がどちらも `dependabot[bot]` で、同じリポジトリの
   ブランチのときだけ (人が dependabot のブランチへ push した回は対象外)。権限はジョブに
   `contents: write` / `pull-requests: write` だけ (auto-merge の操作に要る組 — ADR 0094 の決定 5)
4. **トークンは `GITHUB_TOKEN` のまま。** PAT や GitHub App のトークンは置かない (下の「影響」の
   遅れと引き換え)

## 却下した案

- **PAT / GitHub App のトークンで掛ける**: そのトークンによるマージは push のワークフローを起こすので、
  下の「影響」の遅れが無くなる。代わりに、書き込みの権限を持つ長命の秘密を dependabot 用の secret に
  増やし、`pull_request_target` の回へ渡すことになる。遅れは週に 1〜2 本の依存の更新が次のマージまで
  待つだけで、秘密を増やす理由としては弱い。遅れが困る場面が出たら見直す
- **ワークフローの中で直にマージし、続けて CI を `workflow_dispatch` で起こす**: push を起こせない
  ことへの手当てにはなるが、`deploy` の条件 (`push` の回だけ) と release.yml (push の CI から本番の
  SHA を探す) を合わせて変えることになり、仕組みが増える
- **`gh pr review --approve` で承認してから掛ける**: ruleset は承認を求めていないので要らない

## 影響

- **dependabot のマージは、main の push で走る CI / Deploy と merge-recheck を起こさない。**
  `GITHUB_TOKEN` で掛けた auto-merge のマージは、そのトークンが起こしたイベントとして扱われ、新しい
  ワークフローの実行を作らない。dependabot の変更は、次に main へ入った PR の push の CI でまとめて
  検査・デプロイされる (日に数十本入るので、遅れは多くて数時間)。release.yml は deploy が成功した
  SHA にしか版を打たないので、タグが本番とずれることはない
- 次の push の main の CI が落ちたとき、原因がその PR ではなく先に入った dependabot の更新という
  ことがありうる。前回の main の CI からの差分に dependabot のコミットがあれば、そちらも疑う
- 開いたままの dependabot の PR に後から掛けるには、`@dependabot rebase` で push し直させる
  (ワークフローは opened / synchronize / reopened で走る)
- p5 のグループ (ADR 0030) の minor / patch も自動で入る。入れば以後の新規スケッチの既定の版が上がる

## 関係する ADR

- ADR 0030 (既定の p5.js を 2 系へ移し、以後の版は Dependabot で追従する): 矛盾しない — 決定 4 の
  「minor / patch は CI の E2E が新しい版で確かめる、メジャーは人が判断する」の線をそのまま使い、
  マージを人の手から外すだけ
- ADR 0054 (PR は必ず Issue に紐づけ、紐づかない PR を `ci-gate` で止める): 矛盾しない — dependabot の
  PR を紐づけの検査から外す例外はそのまま。required check は `ci-gate` 1 本のまま
- ADR 0094 (並行マージの組み合わせは、main が進んだ時点で開いている PR を検査し直して止める):
  矛盾しない — dependabot の PR も再検査の対象で、組み合わせで落ちれば auto-merge が外れる。
  外れたあと dependabot が rebase すれば、このワークフローが掛け直す。dependabot のマージ自体は
  merge-recheck を起こさない (上の「影響」)
- ADR 0049 (版は日次で「本番に出た SHA」にだけタグを打ち、GitHub Release で表す): 矛盾しない — deploy が走らない dependabot の
  コミットにはタグが付かず、次の deploy の SHA に含まれて出る
