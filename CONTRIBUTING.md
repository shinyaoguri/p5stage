# 貢献について

興味を持っていただいてありがとうございます。まず期待値をはっきりさせておきます。

**これは個人プロジェクトです。** 開発中で、まだ一般に使える状態ではありません。
設計方針とスコープはメンテナ (@shinyaoguri) が決めます。Issue も Pull Request も歓迎
しますが、**必ずマージするとは限りません**。方向性が合わないという理由でお断りすることが
あります。時間を無駄にしていただかないよう、先に書いておきます。

大きめの変更を考えている場合は、**手を動かす前に Issue で相談してください。**
設計判断は `docs/decisions/` の ADR に記録してあるので、関係しそうなものに目を通していただけると
話が早いです。関係しそうな ADR は `npm run adr:related -- <語>...` で語から探せます。
ADR を足すときは「関係する ADR」の節が要ります (書き方は ADR 0000 の追記)。
画面を追加するときは[デザイン方針](docs/design-system.md)から既存の部品と使い方を選びます。
見た目を新しく決めるときや変更するときは、実装の前に見本帳で案を比べます。
[見た目の判断の進め方](docs/development.md#見た目の判断の進め方)に沿って、決定と確認方法を PR に残してください。

## ライセンスと著作権

このリポジトリは [AGPL-3.0](LICENSE) です (経緯は
[ADR 0022](docs/decisions/0022-open-sourcing-the-repository.md))。

**CLA (Contributor License Agreement) は求めません。** Pull Request を送っていただいた
時点で、その貢献が AGPL-3.0 の下でライセンスされることに同意したものとみなします。
著作権は貢献者ご自身に残ります。

## 開発環境

Node.js のバージョンは `.nvmrc` に従います。npm workspaces のモノレポです。

```bash
npm install
npm run dev
```

構成と開発環境の詳細は [開発ガイド](docs/development.md) を参照してください。

## コーディングエージェントで作業する場合

Claude Code・Codex などのコーディングエージェントに共通する指示 (Issue への紐づけ・実行環境の
別オリジン分離・検証手順の参照先など) は [AGENTS.md](AGENTS.md) にあります。`AGENTS.md` を
自動で読まないツールを使う場合は、作業の前に読ませてください。Claude Code 固有の指示は
`CLAUDE.md` にあり、`AGENTS.md` を取り込んでいます。エージェントに確認なしで任せる操作・確かめてから
行わせる操作・行わせない操作は [docs/agent-operations.md](docs/agent-operations.md) にまとめてあり、
Claude Code の共有の設定 (`.claude/settings.json`) との食い違いは `npm test` が見ます。

## 検証

Pull Request を出す前に、[開発ガイドの「コマンド」](docs/development.md#コマンド)にある
**検証**のコマンドがすべて通ることを確認してください。CI (`.github/workflows/ci.yml`)
でも同じものが走ります。

`worker-configuration.d.ts` は `wrangler types` の生成物です。コミットしないでください。

## テスト

- バグ修正には**失敗する再現テストを先に**書いてください
- 正常系に加えて、失敗系か境界値を最低ひとつ
- 新しいテストは、検証対象の振る舞いを一時的に壊して赤くなることを確かめてから仕上げてください
  (壊しても緑のままのテストは、何も守っていません)
- 同じ結果に別の経路でも届く仕組み (即時の通知と、周期の突き合わせ・alarm の配り直しなど) では、
  **確かめたい経路だけを壊して**赤を見てください。待ちの上限が別の経路の周期より長いと、
  確かめたい経路が壊れていても別の経路が結果を届けて緑のまま通ります。上限は周期より短く取り、
  その値を周期の定数から組んでください (`e2e/live-presence.spec.ts` の `VIEWER_LEFT_TIMEOUT_MS`)

## コミットと Pull Request

[Conventional Commits](https://www.conventionalcommits.org/) 形式で書いてください。

```
<type>(<scope>): <要約>
```

type は `feat` / `fix` / `docs` / `refactor` / `test` / `chore` / `ci` / `perf` / `build`。
1 コミット 1 関心事でお願いします。

squash merge を使うため、**PR のタイトルがそのまま main のコミットメッセージになります。**
タイトルも同じ形式で書いてください (CI が形式を検査します)。Issue を閉じる `Closes #N` は
**コミットではなく PR 本文**に書いてください (squash ではコミット側の記述が GitHub に届きません)。

**変更は Issue から始めます。** PR は必ず Issue を閉じる形で出してください。対応する Issue が
無ければ先に起票します。CI の `ci-gate` が、PR がこのリポジトリの Issue を閉じるか (GitHub が
`Closes #N` を紐づけとして認識しているか) を検査します。Issue を閉じない例外 PR だけ、作成と同時に
`no-issue` ラベルを付けてください。CI の完了後に本文やラベルを直したときは CI を再実行します
([ADR 0054](docs/decisions/0054-pull-requests-close-issues.md))。

PR 本文には目的・変更点・確認方法を書いてください。画面の見た目や動きの証跡は CI の
`shots` ジョブが撮って、Gyazo が使えるときに PR にコメントします (静止画と、動きはアニメーション WebP)。
撮る場面は `e2e/screenshots/` の領域ごとのファイルが宣言しているので、見た目や動きが変わる変更では
確かめたい場面がそこに無ければ足してください (書き方は `e2e/screenshots.spec.ts` の冒頭)。手で触って確かめるのは手元の `npm run dev` です。

PR のタイトルは版の上げ幅とリリースノートにもなります (`feat` / `fix` / `perf` が版を進める。
[運用ガイドの「リリース」](docs/operations.md#リリース-版のタグ))。

要約やコメントは日本語で構いません (コードの識別子は英語)。

## セキュリティ

**脆弱性は公開の Issue に書かないでください。** 報告方法は [SECURITY.md](SECURITY.md) に
あります。このサービスは他者の書いたコードをブラウザで実行するため、実行環境の分離に
関わる問題は特に慎重に扱います。
