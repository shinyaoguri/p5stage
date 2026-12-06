# 開発ガイド

手元で動かす・テストする・PR をマージするまでの手順。デプロイと本番の設定は
[operations.md](operations.md)、コミットや PR の書き方は [CONTRIBUTING.md](../CONTRIBUTING.md) を参照。

## 構成

npm workspaces のモノレポ (ADR 0005)。

| ワークスペース | 役割 | Worker | 本番 |
|---|---|---|---|
| `apps/web` | 本体。Astro (SSR) + 静的アセット + API | `p5stage-web` | https://p5stage.org |
| `apps/preview` | 実行 iframe を配信する別オリジン | `p5stage-preview` | https://preview.p5stage.org |
| `packages/shared` | 両者が使う定義 | — | — |

他者コードを実行するため、実行 iframe は本体と必ず別オリジンに置く (要件 5.1)。
本体と実行環境は postMessage だけでやり取りする (ADR 0007)。

## セットアップ

Node は [.nvmrc](../.nvmrc) のバージョンを使う。

```bash
npm ci
```

`wrangler.jsonc` の `vars` は本番値なので、ローカルでは `.dev.vars` で上書きする。

```bash
cp apps/web/.dev.vars.example apps/web/.dev.vars
cp apps/preview/.dev.vars.example apps/preview/.dev.vars
```

GitHub OAuth を使う (ログイン・保存) なら、`apps/web/.dev.vars` の
`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` にローカル用の OAuth App の値を入れる。
OAuth App は callback URL を 1 つしか持てないので、本番とは別のアプリを作り、
callback URL は `http://localhost:4321/api/auth/callback` にする
(`apps/web/.dev.vars.example` に手順あり)。

セッションは D1 に置くので、ローカルの D1 にスキーマを当てる。
本番への適用は CI (deploy ジョブ) が `--remote` で行うので、手で流す必要は無い。

```bash
npx wrangler d1 migrations apply p5stage --local --cwd apps/web
```

## コマンド

コマンドの一覧の正本はここ。CLAUDE.md・CONTRIBUTING.md は写さずにここを指す
(package.json の script がすべて載っているかは `scripts/check-doc-refs.sh` が週次で見る)。

**検証** — PR を出す前に通す。CI (`.github/workflows/ci.yml`) は上から順に `verify` ジョブで、
`test:e2e` は並行する `e2e` ジョブで走らせる。

| コマンド | 内容 |
|---|---|
| `npm run lint` | ESLint (`npm run lint:fix` で直せるものは直す) |
| `npm run format:check` | Prettier (`npm run format` で整形) |
| `npm run check:numbering` | ADR・マイグレーションの番号の重なり (並行 PR のマージで起きる) |
| `npm run typecheck` | `wrangler types` で型を生成してから各ワークスペースを型検査 |
| `npm test` | Vitest (DOM に依存しない純ロジック。`npm run test:watch` で監視) |
| `npm run build` | 全ワークスペースのビルド |
| `npm run test:e2e` | Playwright (実ブラウザ。下記) |

**開発・計測** — 検証はしない。普段の E2E からは外してある。

| コマンド | 内容 |
|---|---|
| `npm run dev` | 本体の開発サーバ (http://localhost:4321) |
| `npm run dev:preview` | 実行環境の開発サーバ (http://localhost:8788) |
| `npm run shots` | 画面の証跡を `e2e/shots/` へ撮る |
| `npm run measure:bundle` | ビルド成果物の JS を gzip 後の大きさで並べる (`--json` で残し `--compare` で比べる) |
| `npm run perf` | /edit を開いてから打てるまでと LCP を測る |

エディタ (http://localhost:4321/edit) を触るときは両方を起動する
(本体の iframe が実行環境を読み込む)。実行環境はブラウザ側のコード (`apps/preview/client/`)
を Vite でビルドしてから wrangler が配信するため、`npm run dev:preview` は
ビルドを挟んでから起動する。

`worker-configuration.d.ts` は `wrangler.jsonc` から自動生成される型で、コミットしない。

## E2E (Playwright)

`e2e/` に置く。対象は**本体と実行環境を別オリジンで立てた構成**で、
オリジン境界・iframe の属性・Worker が返すヘッダ・Monaco と IndexedDB の実挙動など、
単体テスト (Vitest) では観測できないものを見る。

初回はブラウザ本体の取得が要る。

```bash
npx playwright install chromium
```

サーバの起動は [playwright.config.ts](../playwright.config.ts) が受け持つ。両アプリを
ビルドしてから `wrangler dev` で立て、オリジンは `--var` で渡すので `.dev.vars` は要らない。
ポートは開発サーバ (4321 / 8788) と分けてあり (8790 / 8791)、開発サーバを止めずに回せる。

| コマンド | 内容 |
|---|---|
| `npm run test:e2e` | 全件 |
| `npm run test:e2e -- --grep 別オリジン` | 名前で絞る |
| `npm run test:e2e:ui` | UI モード (対話的に選んで実行・トレース閲覧) |

## マージ運用

main への required check は集約ジョブ **`ci-gate`** 1 本。`verify` / `e2e` / `deploy` の
結果を畳み、すべて success か skipped なら成功する (PR のプレビューのアップロードは
`verify` のステップに畳んである)。条件付きで
skip されるジョブを個別に required にすると「実行されない PR」で永久 pending になり
auto-merge が詰まるため、ゲートを 1 本に集約している。

可逆な変更の PR は CI green を待って自動マージする。

```bash
gh pr merge <番号> --auto --squash
```
