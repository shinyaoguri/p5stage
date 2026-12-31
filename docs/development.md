# 開発ガイド

手元で動かす・テストする・PR をマージするまでの手順。デプロイと本番の設定は
[operations.md](operations.md)、コミットや PR の書き方は [CONTRIBUTING.md](../CONTRIBUTING.md) を参照。

## 構成

npm workspaces のモノレポ (ADR 0005)。

| ワークスペース | 役割 | Worker | 本番 |
|---|---|---|---|
| `apps/web` | 本体。Astro (SSR) + 静的アセット + API | `p5stage-web` | https://p5stage.org |
| `apps/preview` | 実行 iframe を配信する別オリジン | `p5stage-preview` | https://preview.p5stage.org |
| `apps/stats` | 研究用の統計の受け口 (#824 / ADR 0126) | `p5stage-stats` | `https://stats.p5stage.org` (受けるのは `/v1/events` だけ) |
| `apps/demo-gate` | PR のデモの入口 (#1607 / ADR 1607)。[手順](operations.md#pr-のデモ-1607--adr-1607) | `p5stage-demo-gate` | — |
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

前から `apps/preview/.dev.vars` を持っているなら、見本に増えた 3 行 (`PUBLIC_PREVIEW_ORIGIN`・
`PUBLIC_SKETCH_ORIGIN_TEMPLATE`・`PUBLIC_CAST_RUN_ORIGIN_TEMPLATE`) を写す。無いと、実行環境が手元の
ホスト名を知らないものとして断る (#1213)。

GitHub OAuth を使う (ログイン・保存) なら、`apps/web/.dev.vars` の
`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` にローカル用の OAuth App の値を入れる。
本番・Dev・Beta と認証情報を分けるため、ローカル専用のアプリを作り、
callback URL は `http://localhost:4321/api/auth/callback` にする
(`apps/web/.dev.vars.example` に手順あり)。OAuth App を作らずに試すなら、偽 GitHub に繋ぐ
デモモードがある (下記「サンプル作品」の「デモモード」)。

セッションは D1 に置くので、ローカルの D1 にスキーマを当てる。
本番への適用は CI (deploy ジョブ) が `--remote` で行うので、手で流す必要は無い。

```bash
npx wrangler d1 migrations apply p5stage --local --cwd apps/web
```

## コマンド

コマンドの一覧の正本はここ。AGENTS.md (エージェント共通の指示)・CONTRIBUTING.md は一覧をコピーせずにここを指す
(package.json の script がすべて載っているかは `npm run check:doc-refs` が PR ごとと週次で見る)。

**検証** — PR を出す前に通す。CI (`.github/workflows/ci.yml`) は上から順に `verify` ジョブで、
`test:e2e` は並行する `e2e` ジョブで走らせる。

| コマンド | 内容 |
|---|---|
| `npm run lint` | ESLint (`npm run lint:fix` で直せるものは直す)。画面の文言が英語と日本語の両方で書かれているかも見る (`scripts/eslint-both-languages.mjs`。#1328) |
| `npm run lint:css` | Stylelint。`apps/web/src` の CSS と Astro で色・角・影 (ADR 0064) を検査する。共通メニューとツールバーの 3 ファイルでは[余白の直書き](design-system.md#実装と確認)も検査する。移行待ちの一覧 `stylelint-suppressions.json` は #577 で空になった。新しい違反は一覧に足さず直す |
| `npm run check:style-suppressions` | 移行待ちの一覧がいまの違反と一致するか (一覧は減る一方で、いまは空) |
| `npm run check:css-vars` | 本体のページごとに相対 import を辿り、フォールバックの無い `var(--x)` の `--x` がそのページのどこかで定義されているか (#956)。カスタムプロパティはファイルではなく DOM の親子で受け継がれるので、ファイル単位の stylelint では見分けられない「そのレイアウトには定義が無い」を見る。全ページで使う値は `styles/tokens.css` に置く |
| `npm run format:check` | Prettier (`npm run format` で整形) |
| `npm run check:numbering` | ADR・マイグレーションの番号の重なり (並行 PR のマージで起きる) |
| `npm run check:adr` | ADR の書式 (ADR 0000 の追記)。全 ADR の状態が語彙 (試行 / 採用 / 廃止 / 置換) で始まり試行に日付があるか、新しい ADR (0049 以降) に「関係する ADR」の節があるか。`-- --stale-trials=7` で 7 日を過ぎた試行も挙げる (週次の freshness が回す) |
| `npm run check:doc-refs` | 文書の参照の実在 (`scripts/check-doc-refs.sh`)。`AGENTS.md` があり `CLAUDE.md` がコードブロックの外の `@AGENTS.md` の行で取り込んでいるか、追跡中の Markdown が挙げる「ADR NNNN」が実在するか、`AGENTS.md`・`CLAUDE.md`・`README.md`・`CONTRIBUTING.md`・`docs/development.md` が挙げる `npm run <名前>` が package.json にあるか、package.json の script がすべてこの表に載っているか。PR の CI に加えて週次の freshness も回す |
| `npm run check:rephrase` | #375 / #413 で直した、和語へ言い換えすぎた語 (一覧は `scripts/rephrase-terms.mjs`) が、`origin/main` との分岐点からの追加行に戻っていないか。いまは警告だけ (#412)。`-- --all` で作業ツリー全体、`-- --base <rev>` で起点を変える |
| `npm run typecheck` | `wrangler types` で型を生成してから各ワークスペースを型検査 |
| `npm test` | Vitest (DOM に依存しない純ロジック。`npm run test:watch` で監視) |
| `npm run build` | 全ワークスペースのビルド |
| `npm run test:e2e` | Playwright (実ブラウザ。下記) |

**開発・計測** — 検証はしない。普段の E2E からは外してある。

| コマンド | 内容 |
|---|---|
| `npm run dev` | 本体の開発サーバ (http://localhost:4321)。本体の CSP (ADR 0075) は開発サーバでは効かないので、CSP に関わる変更は `npm run test:e2e` (ビルドした本体で動く) で確かめる |
| `npm run dev:preview` | 実行環境の開発サーバ (http://localhost:8788) |
| `npm run adr:related -- <語>...` | 語を含む既存の ADR を、題・状態・当たった行で並べる (「関係する ADR」の節の下調べ。矛盾の判定はしない) |
| `npm run seed:samples` | 開発サーバの D1 / R2 にサンプル作品を置く (下記「サンプル作品」) |
| `npm run stats:export -- --month <YYYY-MM>` | 研究用の統計の確定した 1 か月分を、少数の区分を統合した CSV で標準出力へ書く (本番の D1 を読む。`--local` で手元の `wrangler dev` の D1。手順と権限は [operations.md](operations.md) の「確定・読み出し・保持・削除」) |
| `npm run stats:export -- --log <フォルダ>` | ログイン中の人の操作の記録を手元のフォルダとそろえる (本番の研究用の D1 を読む。`--local` で手元の D1。[operations.md](operations.md) の「ログイン中の人の操作の記録」) |
| `npm run review -- <PR番号>` | PR の変更を、マージ前に手元で触れるように立てる (下記「[PR を手元で確かめる](#pr-を手元で確かめる)」) |
| `npm run dev:github` | デモモードの偽 GitHub (http://localhost:8789)。下記「サンプル作品」の「デモモード」 |
| `npm run shots` | 画面の証跡を `e2e/shots/` へ撮る (動きの証跡 = アニメーション WebP には `ffmpeg` と `img2webp` が要る。無ければ動きだけ省く) |
| `npm run measure:bundle` | ビルド成果物の JS を gzip 後の大きさで並べる (`--json` で残し `--compare` で比べる) |
| `npm run measure:entry -- <入口>...` | 入口 (ページの `.astro` か `_astro/` のチャンク名) から静的な import で届く JS の、ファイルの数と gzip 後の大きさの和 (下記「入口からの静的依存の大きさ」) |
| `npm run measure:d1` | D1 の版・素材参照台帳 (`gist_revisions`・`blob_refs`・`gist_blobs`・`gist_save_months`) の容量 (表と索引のページ) と、保存・古い版の片付けの書き込み行数を、現行のマイグレーションを当てた手元の SQLite で測る (#798 / ADR 0157)。素材 0・2・10 点、素材集合の再利用・差し替え、固定版あり・なしの組を、本体の保存と片付けのコードで流し、試作の形 (キー短縮・素材集合の共有) と並べる。既定は 200 作品 × 150 版で 2 分ほど。`-- --sketches <数> --versions <数> --days <数>` で大きさを、`-- --json` で機械が読む形を出す。本番の D1 には触らない (本番の容量の追い方は [operations.md](operations.md) の「D1 の容量」) |
| `npm run perf` | /edit を開いてから打てるまで・補完が効き始めるまで・LCP を、絞り無しと 4G 相当の回線 (CDP で絞る) で測る。補完は入力可能になり次第、`createCan` を 1 文字 100ms で打ち、`createCanvas` が選ばれるまでを測る (#1038 案 A)。入力時間を含むので、間隔指定なしの旧結果とは分けて読む。`e2e/perf/result.json` の `completionInput` に条件を残す。回線別の観測回数 (k/N) と各回の値を併記し、中央値は観測できた回だけで出す (#985) |
| `npm run measure:class` | 授業の一斉アクセス (一斉に開く・保存が届く・切れて繋ぎ直す・履歴を遡る) を、合成データだけの Worker に 50・100・500 人の順でかけて、応答時間・取り残し・D1 と R2 の読み取りを表にする (#801)。Cloudflare で測る手順と止まる条件は [operations.md](operations.md) の「授業の規模を測る」 |
| `CLASSROOM=1 npx playwright test e2e/classroom.spec.ts --workers=1` | [授業の一斉閲覧とライブ更新](decisions/0122-classroom-public-reads.md) をローカルで計測し、通常利用者の応答と D1・R2 の読み取り、購読が上限 (1,000) まで埋まったときの作者と閲覧者の動きを検証する |

エディタ (http://localhost:4321/edit) を触るときは両方を起動する
(本体の iframe が実行環境を読み込む)。実行環境はブラウザ側のコード (`apps/preview/client/`)
を Vite でビルドしてから wrangler が配信するため、`npm run dev:preview` は
ビルドを挟んでから起動する。

`worker-configuration.d.ts` は `wrangler.jsonc` から自動生成される型で、コミットしない。

### 入口からの静的依存の大きさ

`npm run measure:entry` は、1 つの入口が開くときに先に読み込む JS を、ファイルの数と gzip 後の大きさの和で出す
(#995)。共通部品やライブラリを足す前後で比べるためのもので、#402 の比較のものさし (453e90d の編集の入口で
25 ファイル・1,086.3 KiB) はこの規則で出た値。増え方の良し悪しは変更ごとに比べて決め、一律の CI の閾値にはしない (#402)。

```bash
npm run build
npm run measure:entry -- apps/web/src/pages/edit.astro    # ページの <script> から
npm run measure:entry -- ts.worker.js                     # チャンク名から (末尾のハッシュは省いてよい)
npm run measure:entry -- --root <別の checkout> apps/web/src/pages/edit.astro  # 別の版のビルドを測る
```

- **数えるのはビルド成果物** (`apps/web/dist/client/_astro/` の `.js`) で、ソースではない。ソースから辿ると、
  `.astro` の frontmatter (サーバーで動く) を数えるか、`monaco-editor/...` の深いパスや `?worker` をどう辿るか、
  `@p5stage/shared` を含めるかで値が割れる (#402 の独立レビューでは、同じ SHA から 509.7 KiB と 1,505.7 KiB が出た)。
  成果物ならブラウザに届く形で一通りに決まる。frontmatter は入らず、npm パッケージと `@p5stage/shared` は
  束ねられた分 (使わない部分を落とした後) だけが入る
- **入口**: `.astro` を渡すと、その `<script>` のチャンクを Astro のビルドの対応表 (`dist/server/` の manifest) から引く。
  `<script>` が複数あれば合わせて 1 つの入口にする。レイアウトや部品の `<script>` (`BaseLayout.astro` など) は
  ページの入口に含めず、それぞれ別の入口として測る。Astro が HTML に埋め込んだ小さなスクリプトは、読み込む
  ファイルが無いので数えない。遅延読込のチャンクやワーカーは `_astro/` のチャンク名で渡す
- **辿るもの**: チャンクの最上位の `import … from "./x.js"`・`import "./x.js"`・`export … from "./x.js"`。
  `import()` (遅延読込)、`new Worker(…)` (Monaco の言語ワーカー)、CSS は辿らない
- **数えるもの**: 届いたファイルを一度ずつ、ファイルごとに gzip (Node 標準の zlib、既定の圧縮率) した大きさの和。
  KiB は 1,024 バイトで、合計にはバイト数も添える。ソースが同じでも、読み込む相手のチャンク名 (ハッシュ) が
  変わると gzip は数十バイト揺れる (453e90d と ba9bdc2 の編集の入口で 26 バイト)

`npm run measure:bundle` との違い: `measure:bundle` は全ページ・ワーカー・遅延読込のチャンクをすべて並べて、
本体の JS 全体の太り方を見る。`measure:entry` は 1 つの入口が開くときに読み込む分だけを見る。どちらも配信時の
実転送量 (Cloudflare の圧縮・キャッシュ) とは一致しない。

## サンプル作品

手元の開発サーバは作品が空から始まるので、派生・タグ・履歴などを画面で確かめられない。
`npm run seed:samples` で、架空の作者 4 人の p5.js の小品 14 点とスタジオ 1 つ、ステージ 10 個を
開発サーバの D1 / R2 (`apps/web/.wrangler/state`) に直に置く。マイグレーションを当てた後に流す。

```bash
npm run seed:samples
```

何度流しても同じ状態に戻る (手元でログインした自分が付けたいいねやスタジオへの参加は残す)。
サムネイルは Playwright の chromium で撮る (E2E と同じ `npx playwright install chromium`)。
ブラウザが無ければ撮らずに進み、カードが灰色の枠になるだけ。`-- --no-thumbnails` で撮らない。

定義は [scripts/samples/catalog.ts](../scripts/samples/catalog.ts)、作品のコードは
`scripts/samples/sketches/` にある。どの作品がどの機能の材料かは定義のコメントに書いてある。

| 確かめられること | 入っているもの |
|---|---|
| 一覧・作者ページ | 4 人に散らした作品。いいね・閲覧数・作成日がばらけている |
| 派生と系譜・派生の棚 | 「跳ねる玉」→「重力つき」→「Throw the balls」の 3 代と、限定公開の派生 |
| 履歴・過去の版 | 「跳ねる玉」(3 版)・「Noise flow field」・「格子の波」(2 版) |
| タグ・検索 | 複数の作品で共有するタグ、日本語と英語の題 |
| 限定公開・凍結 | 一覧に出ない作品、元の Gist が消えた作品 |
| スタジオ | 主催 1 人・メンバー 3 人・締切の前後・締切後に出した作品・主催のピック・準備中のコレクション。最後に出る招待 URL から自分もメンバーとして入れる |

**サンプルの Gist は本物の GitHub に実在しない。** 配信の再検証 (10 分ごとに GitHub へ確かめに
行く) を踏ませないよう時計を遠い未来にしてあるので閲覧はできるが、本物の GitHub に繋いだ開発サーバ
では**サンプルからの派生は GitHub の 404 で失敗する**。下のデモモードなら通る。サンプルは架空の作者の
持ち物なので、サンプルそのものへの保存はどちらでもできない (自分の派生に保存する)。
ライブ配信は種で作れないので含まない。

### デモモード (偽 GitHub に繋ぐ)

OAuth App を作らずに、ログイン・サンプルからの派生・保存・いいね・スタジオへの参加まで手元で
通せる。E2E の偽 GitHub (`e2e/fake-github/server.ts`) を開発サーバにも繋ぐ (ADR 0053)。

1. `apps/web/.dev.vars` の `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` を消し、デモモードの
   3 行 (`GITHUB_TEST_ORIGIN` とダミーの ID・Secret — `.dev.vars.example` にコメントで置いてある)
   を生かす
2. マイグレーションと `npm run seed:samples` を済ませる
3. 偽 GitHub・本体・実行環境を別々の端末で立てる

```bash
npm run dev:github
```

```bash
npm run dev
```

```bash
npm run dev:preview
```

ログインすると、誰でも偽の利用者 `e2e-user` になる (認可画面は出ない)。偽 GitHub はサンプルの
Gist (凍結のものを除く) を種と同じ版で持っているので、サンプルから派生すると系譜も種の版に
つながる。作った Gist は `apps/web/.wrangler/state/fake-github.json` に残り、偽 GitHub を
立て直しても消えない (消えると配信の再検証が 404 を見て作品を凍結する)。手元の状態を
まっさらにするときは、D1 / R2 と一緒にこのファイルも消える。

本物の GitHub に戻すときは `.dev.vars` を OAuth App の値に戻す。デモモードで作った作品の Gist は
本物には無いので、戻した後は開けても再検証で凍結される。

## PR を触って確かめる

PR の画面の「View deployment」から、マージ前のアプリに触れるデモが開く。見本の作品が入っていて、保存・ライブ・Cast も動く
([operations.md](operations.md#pr-のデモ-1607--adr-1607))。GitHub のログインで、持ち主だけが開ける。

**本物の GitHub へのログインと、本番のデータでの動きは、デモでは確かめられない。** 別の PR のデモに場所をゆずると開けなくなるので、
そのときは PR の Demo の実行をやり直すか、下の手順で手元に立てる。

## PR を手元で確かめる

手で触る確認は、マージした後に Dev (https://dev.p5stage.org) で行うのを既定にする。main に入った版は自動で出る
([operations.md](operations.md#dev-へ自動で配信する))。本物の GitHub でのログインと、Cast のログイン後の画面は
手元では確かめられないので、必ず Dev で見る。

公開の段階で隠れない変更や、操作感を見て決めたい変更は、本番へ出る前に手元で触る。そういう PR は Draft で出して
auto-merge を掛けず、確かめてから外す。

```bash
npm run review -- <PR番号>
```

PR の先端を確認専用の worktree (`.claude/worktrees/review`) に取り出し、サンプル作品を置いて、デモモードで
本体・実行環境・偽 GitHub を立てる。用意ができると URL が出る。Ctrl-C で 3 つともに止まる。
PR が進んだら、止めて同じコマンドを打ち直す。

- **D1・R2 は毎回空から作る。** 前に試した作品は残らない
- **ポートは開発サーバと同じ** (4321・8788・8789)。使われていれば立てる前に止まるので、先に開発サーバを止める
- **fork からの PR は立てない。** 他人のコードを手元の権限で動かすことになる
- **確認用の worktree では編集しない。** 直すところは PR を作ったセッションか PR のコメントに返す。手元と
  両方で直すと食い違う。変更が残っていると、次に打ったときに上書きせず止まる

worktree は、自動の掃除で消えないようロックしてある。要らなくなったら
`git worktree remove -f -f .claude/worktrees/review` で消す (本体のディレクトリで打つ)。

## E2E (Playwright)

`e2e/` に置く。対象は**本体と実行環境を別オリジンで立てた構成**で、
オリジン境界・iframe の属性・Worker が返すヘッダ・Monaco と IndexedDB の実挙動など、
単体テスト (Vitest) では観測できないものを見る。

ステージの公開判定 (#1137) は、Playwright 用の `e2e/astro.config.mjs` からだけ
`e2e/fixtures/release-context.ts` を組み込む。ローカルの接続先を照合した後にテストごとに
環境・開発者指定・制作の段階を変える。スタジオ (#1172) も同じ仕組みで、参加と主催の段階を
`X-Test-Participation`・`X-Test-Hosting` で別々に変える。
セッション・規約・所有権・所属の検査は通常どおり行う。
スタジオの API を足したら `apps/web/test/studio-release.test.ts` の表に、止まる段階を書く
(表に無いハンドラがあると落ちる)。
ライブ (#1182) は視聴と配信の段階を `X-Test-Live-Viewing`・`X-Test-Live-Broadcasting` で変える。
ブラウザの WebSocket のハンドシェイクには追加のヘッダーが付かないので、同じ名前の cookie でも渡せる。
Durable Object の中では環境を替えられないため、配信中に段階を戻したときの再判定は、実物の
`SketchChannel` に偽の接続を渡す `apps/web/test/live-release.test.ts` が見る。作品の API
(`pages/api/sketches/`) を足したら、同じファイルの表にライブの扱いを書く (表に無いと落ちる)。
残りの機能がすべて本番に出ている環境として試すときは、`X-Test-Others: production` を足す。今の段階のままの
本番の姿は `e2e/release-scope.spec.ts` が見る (#1168)。
Cast (#1203) の段階は `X-Test-Cast` で変える。環境 × 段階と、環境をまたぐ要求の総当たりは
`apps/web/test/cast-release.test.ts` が実物の middleware を通して見る。
英語を既定にする段階 (#1310) は `X-Test-English` で変える。E2E の既定では閉じているので、ヘッダーを
送らない試験では何も付かない URL が日本語になる。文言と URL で要素を探す試験を、どちらの言語にも寄せずに書ける
ようにするため。英語を既定にした本番の形は `e2e/languages.spec.ts` が見るので、画面やリンクを足したらそこにも足す。
手元の `npm run dev` では開いていて、`/` が英語、`/ja/` が日本語になる。
画面の文言は、使う機能のそばか `apps/web/src/lib/i18n/` に `defineMessages` で英語と日本語を並べて書く。ページの
リンクと転送先には言語を付けない (`/ja/` のページでは Worker の入口が付ける)。ブラウザで組むリンクだけは
`scripts/ui/page-locale.ts` の `pagePath` を通す。片方の言語だけの文言・`pagePath` を通さないリンク・言語を省ける
引数は `npm run lint` が落とす (#1328)。片方だけでよいもの (保存する識別子など) は、理由を付けて
`eslint-disable-next-line p5stage/both-languages` で外す。API の応答の `message` は日本語だけでよいが、符号を足したら
英語を `apps/web/src/lib/i18n/api-errors.ts` に足す (無いと `apps/web/test/api-errors.test.ts` が落ちる)。
書き込む API (`POST`・`PUT`・`PATCH`・`DELETE`) を足したら、`apps/web/src/lib/release/beta-writes.ts` の表に、
Beta でも受け付けるか、本番だけかを書く。本番に無い機能の戻せない操作には、機能の名前を書く (#1235・#1168。表に無いと `apps/web/test/beta-writes.test.ts` が落ちる)。
上演 (#1213) の `e2e/cast-performance.spec.ts` は、出力窓に実際に出ている画素で確かめる。
`cast.localhost` には本体のセッション cookie が載らないので、本体の API への要求は `e2e/cast-stage.ts` が
セッションを載せて中継する。`npm run dev` で開いた Cast の画面も、同じ理由でログインしていない表示になる。
配信用のビルドはこの設定を読まない。Dev・Beta の入口の制限と実際のオリジンの照合は
`apps/web/test/environment.test.ts` と `apps/web/test/release-access.test.ts` で確かめる。

初回はブラウザ本体の取得が要る。

```bash
npx playwright install chromium
```

Claude Code のクラウド環境のように、入っている Chromium の版が `@playwright/test` の探すものと合わず、
外へのダウンロードも絞られていて上の取得ができないときは、環境変数 `PW_CHROMIUM_EXECUTABLE` で
手元の Chromium の実行ファイルを指す (#1004)。未設定なら何も変わらない。

```bash
PW_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium npx playwright test
```

実行ファイルの版が Playwright の想定より古いと、細かな挙動がずれることがある。落ちたときは、
まず本来の版で回しても落ちるかを見る。この環境は `https_proxy` を持つが、E2E のブラウザは
プロキシを通さずに直に出す設定にしてあるので (`--proxy-server=direct://`)、偽 CDN への振り向けは効く。

サーバの起動は [playwright.config.ts](../playwright.config.ts) が受け持つ。両アプリを
ビルドしてから `wrangler dev` で立て、オリジンは `--var` で渡すので `.dev.vars` は要らない。
ポートは開発サーバ (4321 / 8788) と分けてあり (8790 / 8791)、開発サーバを止めずに回せる。
研究用の統計の受け口 (`apps/stats`) も 8794 で立て、作品ページが送る本文を本物の受け口に受けさせる
(`e2e/research-stats.spec.ts`。受け口の `STATS_ACCEPTING` は E2E だけ `"true"`)。

E2E の D1・R2・Durable Object は開発サーバとは別の置き場 (`apps/web/.wrangler/e2e`・
`apps/stats/.wrangler/e2e`) に持ち、**サーバを立てるたびに消して空から作る** (#864。
`e2e/reset-persist.ts`)。持ち越すと、別のブランチで別の番号で当てたマイグレーションが残り、
名前違いの同じマイグレーションが `duplicate column name` で落ちてサーバが起動しない。
立っているサーバを使い回すとき (`test:e2e:ui` を開いたまま回すなど) と、同じ worktree の別の実行が
回している最中は消さない。

本体のスキーマと種は `e2e/seed-state.ts` がまとめて置く (3 秒ほど。#1501)。`wrangler` を 1 件ずつ起こすと
CI の 1 台ごとに 1 分かかるので、空の D1 には全部のマイグレーションと種を 1 本の SQL で当てる。本番と同じ
`wrangler d1 migrations apply` で空から全部当たることは、CI の verify が確かめる。

E2E のブラウザは**外部の名前をどれも引けない** (#787。`localhost`・`*.localhost`・`127.0.0.1` だけに届く)。
CDN に届かない環境でも同じ結果になるよう、既定のスケッチが読む p5.js の CDN (`cdn.jsdelivr.net`) の名前だけを
偽 CDN (`e2e/fake-cdn/server.ts`。8795 の HTTPS) へ振り向け、npm の p5 (shared の `devDependencies.p5`) で答える。
証明書は起動のたびに `openssl` で作る自己署名で、ブラウザに受け入れさせる。CDN の URL と配信そのものは
project `p5-cdn` の `e2e/p5-cdn.spec.ts` だけが外へ出て確かめるので、CDN が壊れたときや手元がオフラインのときに
落ちるのはこの 2 件だけになる。
spec で起動の引数を足すときは `launchOptions` を直に書かず、`e2e/browser.ts` の `offlineLaunch([...])` を使う。
Playwright は設定の値と足し合わせずに置き換えるので、直に書くとこの振り向けが消える (#1475)。

外形監視 (p5stage-status) の今の設定と食い違っていないかは `e2e/monitoring.spec.ts` が見る (#1302)。CI は監視の
リポジトリを checkout して渡す。手元では、取得した場所を `P5STAGE_STATUS_DIR` に渡したときだけ走る。落ちたら
[operations.md の手順](operations.md#外形監視と食い違う変更をする-1302--adr-0050) で直す。

E2E のポートは全 worktree で共通なので、**同時に回せるのは 1 つの worktree だけ** (#278)。
回している間は git の共通ディレクトリに `p5stage-e2e.lock` を持ち、別の worktree が
始めると終わるまで待つ (最長 30 分)。落ちた実行が残したロックは、持ち主のプロセスが
居なければ次の実行が取得し直す。手で消すなら `rm "$(git rev-parse --git-common-dir)/p5stage-e2e.lock"`。

デバッガの受け口 (inspector) は 9330〜9332 を使う。開発サーバ (`astro dev`・`wrangler dev`) は既定の
9229 が埋まっていると 9230 から順に空きを探すので、そこから離してある (#1084)。それでも同じ worktree の
プロセスが inspector のポートだけを使っていて、対応する HTTP のポートが空いているときは、`wrangler dev` が
起動できないので、番号と pid を出して回す前に止める。そのプロセスを止めてから回し直す (自動では止めない)。
HTTP のポートも使われていれば、立っているサーバとして使い回す。

手元で `CI=1` を付けてもロックとポートの検査は外れない (外れるのは GitHub のホストする Actions の
runner だけ。#477)。`CI=1` が止めるのは、立っているサーバの使い回し (`reuseExistingServer`) の方。

| コマンド | 内容 |
|---|---|
| `npm run test:e2e` | 全件 |
| `npm run test:e2e -- --grep 別オリジン` | 名前で絞る |
| `npm run test:e2e:ui` | UI モード (対話的に選んで実行・トレース閲覧) |

CI は通常の E2E を独立した 16 台に件数で均等に分ける (#836)。Playwright の `--shard` は並びを端から切り、
重いテストが 1 台に集まるので、同じ並びを 1 件ずつ順番に配る (`scripts/e2e-shard.ts`。#1502)。別々の台へ
分かれるので、テストどうしの順番に頼らない (`mode: "serial"` は使えない。書くと CI が落ちる)。
1 台が落ちても残りの台は最後まで回す。手元で各台の担当を再現するには、次の `1/16` の分子を 1〜16 に替える。

```bash
node scripts/e2e-shard.ts 1/16 > shard.txt && npm run test:e2e -- --test-list=shard.txt
```

PR の画面の証跡は `shots` ジョブが並行して撮り、結果を PR に貼る。マージの判定は撮影を待たない。

画像の置き場の Gyazo は、API の全リクエストの合計が [1 日 12,500 回まで](https://gyazo.com/api/docs/errors)。
枠を新しい画像に使うため、直近の PR に貼ったものと 1 バイトも違わない画像は上げ直さず、その URL を貼る
(`scripts/share-shots.ts`。#1418)。撮影のたびに変わるものが写る場面は毎回上げ直しになるので、場面は
`e2e/screenshots/steady.ts` の `test` で書く。画面に出る時刻と乱数を固定し、p5.js の作品を決まったコマで止める
(動きを録る場面では止めない。#1544)。**証跡に写る日時は実際の時刻ではない。**上限に達した回は、貼れなかった枚数を
コメントに出し、画像を artifact `shots` (7 日) に残す。上げた回数と使い回した枚数はステップのログに出る。

CI では `retries: 1` で 1 回だけ再試行する。再試行で通ったテスト (揺れ) と落ちたテストは、e2e ジョブの
summary に表で出る (テスト名・場所・試行の回数・最後の失敗。`scripts/e2e-flaky-report.mjs`)。ジョブが green
でも揺れは起きているので、表は毎回出る。抜いた一覧は artifact `e2e-flaky-<番号>` (30 日) にも残す。

main の push では、各台でそれでも落ちたテストだけを `--last-failed --retries=0` でもう一度回し、通れば deploy へ
進む (ADR 0104)。回し直しで落ちたとき、落ちたテストの一覧で確かめ直せないとき (サーバが起動しない・spec の
読み込みの失敗など) は今までどおり deploy が止まる。PR では回し直さないので、揺れで落ちた PR は CI を再実行する。

`e2e-flaky-<番号>` は揺れも失敗も無い回には残らない。

### PR の画像差分

文書のみを除く PR の `shots` で、base SHA とマージ結果のメニュー全開・同意ダイアログ・
作品一覧 (通常と白枠完成時) を同じ runner で撮る。[ADR 0160](decisions/0160-pr-visual-diff.md) の試行中。
ジョブ要約で SHA・環境と各場面の結果を確認する。Gyazo が使えるときは PR の既存の証跡に、
変わった場面だけ変更前・変更後・差分 (ピンクが変化した画素) と画素数を加える。
画像の寸法違いも差分に含む。「比較不能」は撮影・比較のログを確認する。共有できない場合も要約は残る。

メニューの画像比較では、見本帳の「部品」より前の内容と、部品の節のメニュー見出しより前の内容を
撮影時だけレイアウトから外す (#1066)。スクロール後に前の節の高さの端数が残るのを防ぎ、
実物のボタンとパネルを画面の固定範囲で撮る。後ろの説明や別の見本は、スクロールに必要な高さを
保ったまま隠し、比較への写り込みを防ぐ (#1077)。通常の見本帳と、既存の静止画・WebP の撮影はそのまま。

手元で再現するには、同じ端末で比較元と変更後の作業ディレクトリを分け、それぞれで `npm ci` を済ませる。
変更後の `e2e/visual.spec.ts` と `e2e/shot-scenes.ts` を比較元の検証用コピーにも置く。
両方で順に次の 1 行目を実行し、撮影が成功したら変更後のディレクトリで 2 行目を実行する。

```bash
SHOTS=1 npx playwright test e2e/visual.spec.ts --project=chromium
node e2e/visual-diff.ts ../base/e2e/shots/visual
```

`../base` は比較元の場所に置き換える。確認する画像は `e2e/shots/visual/manifest.json` に列挙される。
画像は Git に入れない。差分の有無だけでは採否を決めず、[最新の決定](#見た目の判断の進め方)と照合する。
動きは `e2e/appear.spec.ts`・`e2e/sketch-grid.spec.ts` と WebP を見る。

### 揺れの多いテストを隔離して直す

**基準: 直近 7 日で 3 回揺れたテスト** (ADR 0104 の決定 4)。数えるのは、再試行で通った回 (main・PR を
問わない) と main で落ちた回。PR で落ちた回はその PR の不具合のことがあるので数えない。週次の freshness が
数えて、候補を `freshness` ラベルの Issue に報告する。手元で数えるときは次のとおり (`gh` の認証が要る)。

```bash
node scripts/e2e-flaky-tally.mjs shinyaoguri/p5stage --days 7 --threshold 3
```

候補が出たら、次の 1 本の PR で隔離する。

1. 直す Issue を起こす (Milestone「開発基盤」。題にテスト名、本文に回数の表とエラー、e2e ジョブの summary や
   artifact `e2e-failure-<番号>` のトレースへのリンク)
2. テストの名前 (`test(...)` か `test.describe(...)` の題) の末尾に ` @quarantine` を付ける。付けたテストは
   普段の E2E から外れる (`playwright.config.ts` の `grepInvert`)。PR 本文に `Refs` で 1. の Issue を書く
3. 直す側は、`QUARANTINE=1 npm run test:e2e -- --grep @quarantine --repeat-each 10` で隔離したテストだけを
   繰り返し回して揺れが消えたことを確かめ、同じ PR で ` @quarantine` を外して Issue を閉じる

隔離したテストは CI で回らないので、守っていた振る舞いはその間検査されない。外したまま放置しないよう、
`@quarantine` が残っている限り freshness が毎週その場所を報告する。

## 見た目の判断の進め方

まず[デザイン方針](design-system.md)で原則・適用範囲・例外を調べる。
例えば[メニューとダイアログ](design-system.md#メニューとダイアログ)では外枠の扱いが異なる。
[作品一覧](design-system.md#作品一覧)では試行中の白枠と次に比較する札の配置を区別する。
実値は [tokens.css](../apps/web/src/styles/tokens.css)、実物は[見本帳](https://p5stage.org/design)、
理由と試行・採用の状態は ADR、最新の判断と残件は画面ごとの親 Issue を見る。

1. **部品を選ぶ。** 通常の画面追加は既存の部品と使い方を選び、手順 3 へ進む。
2. **見た目を新設・変更する場合は先に比べる。** [ADR 0114](decisions/0114-design-trials-before-implementation.md)
   に従い、2〜3 案を `apps/web/src/components/design-trials/<id>.astro` に実際のクラスとトークンで描く。
   本番の `/design#trial-<id>` で比べ、選んだ理由を親に残す。本体の実装 PR で比較用ファイルを消し、
   見た目の ADR を「試行」で起こす。作業を分け直したら元の子のタイトルと本文を残件に合わせ、実装済みの項目は回帰確認に移す。
3. **PR 作成時に照合する。** 親と子の最新の決定をコメントまで読み、決定が変わっていたらテストの期待値も見直す。
   確認方法に決定のリンク (再利用なら方針書の該当節)、変える点と維持する点、それぞれを確かめるテストと
   静止画を対応づける。動きは途中の状態のテストとアニメーション WebP も示す。各 PR は子を `Closes #N` で閉じる (ADR 0054)。
4. **試行を評価する。** 例として 12 月 18 日にマージし、対象の変更を含む web の本番反映が同日初めて成功すれば
   18 日から試行する。延期で 20 日に初めて成功したら親に「反映待ち」と記録した期間を除き、20 日から数える
   ([ADR 1250](decisions/1250-production-promotion.md))。共通化の実装を採用しても、見た目は本番で
   3 日以上使い、画面の未決案がなくなってから採用し、親を閉じる。試行中の変更は同じ ADR に記録する。
   7 日を過ぎた試行は週次の freshness が知らせる。

## マージ運用

main への required check は集約ジョブ **`ci-gate`** 1 本。`verify` と文書だけかを判定する `scope` の成功に加え、
文書だけ・昇格の記録だけの PR を除き `e2e` の全台の成功を求める (PR のプレビューのアップロードは
`verify` のステップに含めてある)。main へのマージでは本番に反映しない。反映は昇格 PR だけが起こす
([operations.md](operations.md#本番へ昇格する-1250--adr-1250)・ADR 1250)。Dev・Beta・本番の反映は、検査のステップの成功で
対象の SHA を選ぶので、ステップの名前を変えるときは `scripts/deploy-plan.mjs` も直す。条件付きで
skip されるジョブを個別に required にすると「実行されない PR」で永久 pending になり
auto-merge が詰まるため、ゲートを 1 本に集約している。

CodeQL のコードスキャン (`.github/workflows/codeql.yml`) は別のワークフローで、`ci-gate` にも
required にも入れていない (ADR 0112)。結果は Security タブのアラートと PR の Code scanning の注釈で見て、
対応が要るものは Issue に起票する。

`ci-gate` は PR が Issue に紐づいているか (本文の `Closes #N` を GitHub が閉じる対象として
認識しているか) も確かめる (`scripts/check-pr-issue.mjs`・ADR 0054)。例外は `no-issue` ラベルと
dependabot の PR だけ。CI の完了後に本文やラベルを直したときは CI を再実行する。

Issue は起票したらその場で Milestone を付ける (どれから進めるかは Milestone が並べる。並びとその理由は
`docs/roadmap.md`・ADR 0074)。Milestone の無い未完了の Issue は、週次の freshness が
`scripts/check-issue-milestones.mjs` で拾って報告する。

可逆な変更の PR は CI green を待って自動マージする。

```bash
gh pr merge <番号> --auto --squash
```

dependabot の PR は、minor / patch なら `dependabot-auto-merge` ワークフローが開いた時点で auto-merge を
掛ける (ADR 0100)。入るかどうかは人の PR と同じく `ci-gate` が決める。major (グループに 1 件でも混ざれば
その PR ごと) には掛けないので、手で見てから `gh pr merge <番号> --auto --squash` する。このマージは
`GITHUB_TOKEN` によるので、main の push で走る CI と `merge-recheck` を起こさない。dependabot の
変更は、次に main へ入った PR の push でまとめて検査・デプロイされる。開いたままの dependabot の PR に
後から掛け直したいときは、PR に `@dependabot rebase` とコメントする (push し直した回でワークフローが走る)。

PR の CI は分岐した時点の main と合わせて走るので、並行する 2 本の PR がそれぞれ green でも、合わさった
main は誰も検査していない (番号の重複 #378、stylelint の一覧 #442)。main が進むたびに `merge-recheck`
ワークフロー (`scripts/recheck-merged.sh`・`scripts/merge-recheck.mjs`・ADR 0094) が、開いている PR を
新しい main と合わせて verify の決定論的な検査 (e2e は除く) で回し直す。main だけなら通るのに合わせると
落ちる PR は、auto-merge を外してコメントする。コメントが付いたら main を取り込み、落ちた検査 (ジョブの
summary に名前がある) を手元で直して push し、auto-merge を掛け直す。番号が重なったときは、ADR なら
その決定を扱う Issue の番号へ (ADR 0000 の追記)、マイグレーションなら空いている番号へ振り直し、
「ADR NNNN」などの参照も直す。

組み合わせで main が壊れたときは、直す Issue か PR にラベル `semantic-conflict` を付ける。Organization へ
移して merge queue を使うかの判断に、この数を使う (条件は ADR 0094)。
