# p5stage

このファイルは、このリポジトリで作業するコーディングエージェント (Claude Code・Codex など) に
共通する指示の正本。Claude Code は `CLAUDE.md` から取り込む。どのエージェントにも成り立つ指示は
ここに書き、特定のエージェントでしか成り立たない指示はそのエージェントのファイル (Claude Code なら
`CLAUDE.md`) に置く。人間向けの貢献の手引きは `CONTRIBUTING.md`。

p5.js スケッチを書き、見せ、共有するプラットフォーム。独自性の中心は、作品が書かれていく過程を
作品の一部として見せる舞台であること (画面ではライブコーディングと版の履歴、会場では cast の
プロジェクションマッピング)。それを作者の所有 (正本は作者の Gist)・スタジオ・ファンから作者への支援が
支える (ADR 0102)。
授業・ワークショップ・勉強会などで作品を持ち寄るスタジオ機能 (ADR 0043) は、開設から提出・結果の発表まで
入っている (要件 3.8)。将来的にチュートリアル機能を予定。

要件の正本は `docs/requirements.md`。進捗と課題は個別の Issue に積み、どれから進めるかは
GitHub の Milestone が並べる (未完了の Issue は必ずどれかの Milestone に入れる)。
Milestone の並びとその理由・原則は `docs/roadmap.md` (ADR 0074)。

一般公開までの計画・進み具合・持ち主を待っていることは [#1304](https://github.com/shinyaoguri/p5stage/issues/1304)
にまとめてある。複数のアカウントのエージェントが並行して進めているので、作業を選ぶ前に読み、そこに書かれた
状態を変えたら該当する行を直す。#1304 自体は着手する Issue ではない。

持ち主が Dev・Beta・本番で手で確かめることは [#1381](https://github.com/shinyaoguri/p5stage/issues/1381) だけに集める。
持ち主が見ないと分からない変更 (見た目・操作感・本番のデータでの動き) をマージしたら、そこに 1 行足す。
自動の検査で足りるものは足さない。書き方は #1381 の末尾にある。

<!-- repo-core:begin sha256=db4c0334333a 生成物。直すのは shinyaoguri/claude-plugins の plugins/repo-standards/core/core.md -->
## 共通の核

shinyaoguri のリポジトリに共通する最低限の規約。**食い違うときは、この節の外に書いたリポ固有の規約が優先する。**

1. 変更は Issue から始め、PR 本文の `Closes #N` で閉じる (コミット側に書くと squash で消える)。閉じる Issue が無い例外には `no-issue` ラベルを付ける。CI が紐づけを見ていないリポでは任意
2. main へは PR と CI を通してだけ入れる。直接 push・force push・検査の迂回をしない
3. ブランチは `<type>/<短い説明>`。PR タイトルとコミットは Conventional Commits (`<type>(<scope>): <要約>`。type は feat / fix / docs / refactor / test / chore / ci / perf / build)。squash merge なので、PR タイトルがそのまま履歴になる
4. 1 PR は 1 つの説明で筋が通る範囲にする。途中で見つけた問題は、根本原因が同じなら同じ PR で直し、違えば起票する
5. 着手したら Issue に `status: in progress` を付け、merge か中断で外す
6. プラン・経過・決定は、会話や記憶ではなく Issue / PR に残す。PR 本文には目的・変更点・確認方法を書く
7. 恒久的な設計判断は ADR に書く。置き場は既にある所 (無ければ `docs/decisions/`)、新しい番号はその決定を扱う Issue の番号にする
8. バグ修正は、失敗する再現テストを先に書く
9. 新しいゲート・フック・ラベル・ワークフローは、塞ぐ実害を Issue で示せるときだけ足す
10. 秘密情報・個人情報・実データを、コミットにも投稿にも載せない
11. エージェントの投稿と、新しく作る Issue / PR の本文には、末尾にエージェント名とモデルの署名を付ける
12. PR 本文が揃い、必須チェックがあるリポでは、指示を待たず `gh pr merge --auto --squash` を掛けてよい。人の判断を待つ PR は Draft にして、理由を先頭に書く
<!-- repo-core:end -->

## 検証コマンド

一覧の正本は `docs/development.md` の「コマンド」(検証と、開発・計測に分けてある)。
ここには写さない。required check は集約ジョブ `ci-gate` 1 本。可逆な変更の PR は
`gh pr merge <番号> --auto --squash` で CI green を待って自動マージする。
CI の完了を `gh run watch` で待たない (期限が無い)。
`gh issue`・`gh pr` が 403 になるクラウドのセッションでは、`docs/cloud-sessions.md` の `gh api` で読み替える。
本番へ出たものは、日次の `release.yml` が本番の SHA に版のタグと Release を打つ
(ADR 0049。タグは手で打たない。急ぐときは PR に `release:now`)。

**PR にプレビュー URL は出ない** (ADR 0088・1289)。PR での見た目の確認は
`shots` ジョブが撮って PR に貼る静止画 (Gyazo)、動きの証跡は同じジョブが録画から作るアニメーション
WebP (#297)、手で触っての確認は手元の `npm run dev`。
証跡の共有にはリポジトリシークレット `GYAZO_ACCESS_TOKEN` が要る (無ければ黙って省かれる)。

## 次に着手する Issue の選び方

判断の基準はこの節と `docs/roadmap.md`、汎用の手順 (並行する作業の集め方・着手印の付け外し) は共通のスキル
`next-task` が持つ。スキルはこのリポジトリに複製しない。

- **スキルを使える環境**: 配布元は [shinyaoguri/claude-plugins](https://github.com/shinyaoguri/claude-plugins)
  の `repo-standards` プラグイン。Claude Code では `/plugin marketplace add shinyaoguri/claude-plugins` の後に
  `/plugin install repo-standards@shinyaoguri` で入り、`/next-task` で起こす。候補を絞るときは下の基準を先に当てる
- **スキルを使えない環境 (Codex など)**: 下の手順をそのままたどる

1. 進行中の作業を集める: `gh issue list --label "status: in progress"`、
   `gh pr list --json number,title,headRefName,files`、`git worktree list`
2. 未完了の Issue から次を外す: 着手印 (`status: in progress`) が付いている / 進行中の PR と触るファイルが
   重なる / 先に要る Issue が終わっていない / 決めることが残っている。最後の 2 つは本文だけでは分からないので、
   `gh issue view <番号> --json body,comments` でコメントまで読む (後のコメントの決定が本文より優先。
   決まったものには「着手可能」「着手できる状態」と書いてある)
3. 残りを Milestone の並び (`docs/roadmap.md` の「これから」) の順に見る。「開発基盤」は並びと関係なく
   いつ取ってもよい。「v2 以降」は、着手できるとコメントで決まったものだけを候補にする
4. 選んだ Issue に `gh issue edit <番号> --add-label "status: in progress"` で印を付け、前提が今のコードでも
   成り立つかを確かめてから始める。PR がマージされるか中断したら `--remove-label` で外す

## 操作の許可・要確認・禁止

正本は `docs/agent-operations.md` (ADR 0141。代表例の表と、ツールごとに設定で強制できる範囲)。
ツールの設定に無い書き方のコマンドでも、同じ方針に従う。

- **通常の merge は Dev までで、本番へ届く経路は昇格 PR の merge だけ。** 昇格 PR (`.github/promotions/`) を
  作る・merge する、Beta への配信、凍結は持ち主が行う (ADR 1250)。版は `release.yml` が自動で出す
- **確かめてから行う**: force push、`git stash drop` / `clear` (stash は全 worktree で共有)、
  CI の再実行、`release:now` ラベル、本番のデータを読む操作、不可逆な変更の PR の merge
- **行わない**: 手動のデプロイと巻き戻し、本番の secret・D1・R2 の変更、手動のリリースとタグ、
  `gh workflow run`、main への直接の push や検査の迂回

## リポ固有の注意

- **作業は必ず Issue に紐づける** (ADR 0054)。着手前に対応する Issue を探し、無ければ起票してから
  着手する。PR 本文の `Closes #N` を `ci-gate` が検査する (例外は `no-issue` ラベルだけ)
- npm workspaces のモノレポ。`apps/web` (本体) / `apps/preview` (別オリジンの実行環境) /
  `packages/shared` (共有定義)
- **他者コードを実行するため、実行 iframe は本体と必ず別オリジンに置く** (要件 5.1)。
  両者を同一オリジンに寄せる変更は入れない
- エディタ機能は `~/Repos/canvastage` (メンテナの手元にあるローカルリポジトリ。無い環境では参照しない)
  を参考にする。ただしあちらは same-origin iframe / 単一パッケージ / Pages Functions が前提で、
  設計が違う箇所は移植ではなく作り替えになる
- 外形監視 (`shinyaoguri/p5stage-status`) は本番の URL・応答・本文の文字列で障害を判定する。
  `e2e/monitoring.spec.ts` が落ちたら、テストを緩めず、監視の側も直す。順番は `docs/operations.md` の
  「外形監視と食い違う変更をする」
- **画面の文言は英語と日本語の両方を書く** (既定は英語、`/ja/` が日本語。ADR 0971)。文言の修正も新しい機能も、
  片方だけでは終わりにしない。辞書の書き方は `docs/development.md`、漏れは `npm run lint` が落とす (#1328)。
  説明は 1 文を目安に短くする
- `worker-configuration.d.ts` は `wrangler types` の生成物。コミットしない・手で編集しない
- 設計判断 (技術選定・アーキテクチャ・運用方針) は `docs/decisions/` の ADR に残す。番号は連番ではなく
  **その決定を扱う Issue の番号** (4 桁) にする (並行する PR と重ならない。ADR 0000 の追記)。新しい ADR には
  「関係する ADR」の節を書く (同じ論点の既存 ADR を `npm run adr:related -- <語>...` で探し、決定ごとに
  矛盾しない / 覆す (理由) を書く。書き方は ADR 0000 の追記。CI の `check:adr` が節の有無を見る)
