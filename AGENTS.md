# p5stage

このファイルは、このリポジトリで作業するコーディングエージェント (Claude Code・Codex など) に
共通する指示の正本。Claude Code は `CLAUDE.md` から取り込む。どのエージェントにも成り立つ指示は
ここに書き、特定のエージェントでしか成り立たない指示はそのエージェントのファイル (Claude Code なら
`CLAUDE.md`) に置く。人間向けの貢献の手引きは `CONTRIBUTING.md`。

p5.js スケッチを書き、見せ、共有するプラットフォーム。独自性の中心は、作品が書かれていく過程を
作品の一部として見せる舞台であること (画面ではライブコーディングと版の履歴、会場では cast の
プロジェクションマッピング)。それを作者の所有 (正本は作者の Gist)・スタジオ・ファンから作者への支援が
支える (ADR 0102)。
将来的にチュートリアル機能を予定。授業・ワークショップ・勉強会などで作品を持ち寄る
スタジオ機能 (ADR 0043) は最小形が入っている。

要件の正本は `docs/requirements.md`。進捗と課題は個別の Issue に積み、どれから進めるかは
GitHub の Milestone が並べる (未完了の Issue は必ずどれかの Milestone に入れる)。
Milestone の並びとその理由・原則は `docs/roadmap.md` (ADR 0074)。

## 検証コマンド

一覧の正本は `docs/development.md` の「コマンド」(検証と、開発・計測に分けてある)。
ここには写さない。required check は集約ジョブ `ci-gate` 1 本。可逆な変更の PR は
`gh pr merge <番号> --auto --squash` で CI green を待って自動マージする。
CI の完了を `gh run watch` で待たない (期限が無い)。
merge で本番へ出たものは、日次の `release.yml` が本番の SHA に版のタグと Release を打つ
(ADR 0049。タグは手で打たない。急ぐときは PR に `release:now`)。

**web (本体) に PR プレビュー URL は出ない。** Durable Object を持つ Worker には
Cloudflare がプレビュー URL を発行しないため (ADR 0017 の申し送り)。PR での見た目の確認は
`shots` ジョブが撮って PR に貼る静止画 (Gyazo)、動きの証跡は同じジョブが録画から作るアニメーション
WebP (#297)、手で触っての確認は手元の `npm run dev`。
証跡の共有にはリポジトリシークレット `GYAZO_ACCESS_TOKEN` が要る (無ければ黙って省かれる)。

## 操作の許可・要確認・禁止

正本は `docs/agent-operations.md` (ADR 0141。代表例の表と、ツールごとに設定で強制できる範囲)。
ツールの設定に無い書き方のコマンドでも、同じ方針に従う。

- **本番へ届く経路は PR の merge だけ。** merge 後のデプロイと版は CI と `release.yml` が自動で出す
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
- `worker-configuration.d.ts` は `wrangler types` の生成物。コミットしない・手で編集しない
- 設計判断 (技術選定・アーキテクチャ・運用方針) は `docs/decisions/` の ADR に残す。新しい ADR には
  「関係する ADR」の節を書く (同じ論点の既存 ADR を `npm run adr:related -- <語>...` で探し、決定ごとに
  矛盾しない / 覆す (理由) を書く。書き方は ADR 0000 の追記。CI の `check:adr` が節の有無を見る)
