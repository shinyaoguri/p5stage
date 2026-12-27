# クラウドのセッションで進める

Claude Code のクラウド環境 (claude.ai/code) で、Issue の選択から PR のマージまでを進めるときに、手元と違う所を
まとめる (#1239)。規約と許可の範囲は [AGENTS.md](../AGENTS.md) と [agent-operations.md](agent-operations.md) のままで、
ここには読み替えだけを書く。2026-12 に実際に動かして確かめた。違っていたら実測を優先し、この文書を直す。

## 分担

開発は既定でクラウドで行い、手元の確認が**いつ要るか**で分ける。

| 区分 | 進め方 |
| --- | --- |
| クラウドで完結する | 自動の試験と、PR に貼られる静止画・動画で確かめ、マージまで進める |
| マージの後に人が見る | Dev に出た版で確かめる。見ることは [#1381](https://github.com/shinyaoguri/p5stage/issues/1381) に 1 行足す |
| 手元で始める | プロジェクタやディスプレイを見ながら決めること。本番の secret・巻き戻し・D1 の調査は持ち主が行う |

クラウドの環境に、本番の資格情報を置かない。

## GitHub の操作

`gh issue`・`gh pr` (`diff --name-only` を除く) と `gh repo view` は GraphQL を使うので 403 になる。
`gh api` の REST で行う。`gh auth status` が「token is invalid」と出しても、`gh api` は通る。

以下は `R=repos/shinyaoguri/p5stage` として書く。

| したいこと | 打つもの |
| --- | --- |
| 未完了の Issue の一覧 | `gh api "$R/issues?state=open&per_page=100&page=1"` (PR も混ざる。`pull_request` のある行を除く) |
| 着手印の付いた Issue | `gh api -X GET $R/issues -f labels="status: in progress"` |
| Issue を読む | `gh api $R/issues/<番号>` と `gh api $R/issues/<番号>/comments` |
| 着手印を付ける | `gh api -X POST $R/issues/<番号>/labels -f "labels[]=status: in progress"` |
| 着手印を外す | `gh api -X DELETE "$R/issues/<番号>/labels/status:%20in%20progress"` |
| 進行中の PR と触るファイル | `gh api "$R/pulls?state=open"` と `gh api $R/pulls/<番号>/files` |
| PR を作る | `gh api $R/pulls -f title=… -f head=<ブランチ> -f base=main -F body=@<ファイル>` |
| 自動マージを掛ける | `gh api -X PUT $R/pulls/<番号>/ccr/auto_merge -f merge_method=squash` |
| Draft を外す | `gh api -X PUT $R/pulls/<番号>/ccr/ready_for_review` |
| CI の結果 | `gh api "$R/commits/<SHA>/check-runs?per_page=100"` |

- `/ccr/` は GitHub の API ではなく、クラウドのプロキシが足した経路。手元の `gh` では使えない
- `.claude/settings.json` の `deny`・`ask` はコマンドの文字列を見るので、**禁止・要確認の操作を `gh api` で行っても
  止まらない**。`gh api` の書き方は幾通りもあって文字列では止めきれないので、規則は足さず指示に留める。
  リリース・タグ・ワークフローの起動・リポジトリ変数の変更は `gh api` でも行わない。CI の再実行と
  `release:now` は `gh api` でも先に人に確かめる
- 「CI の再実行をしない」ので、落ちた試験は手元と同じく原因を直して push する

## main と衝突したとき

PR の見張り (Auto-fix) は、main が進んで起きた衝突では起きない。PR のセッションを開き、main を取り込むよう頼む。
セッションの側は `git fetch origin main` の後に `git merge origin/main` で取り込み、rebase と force push はしない。
依存が変わったら `npm ci` を行う。

無操作の環境は回収され、push していない変更は消える。区切りごとに push する。

## 環境

| 項目 | 読み替え |
| --- | --- |
| Node | 既定は 22。`.nvmrc` に合わせるなら、コマンドごとに `export PATH=/opt/node24/bin:$PATH` を先に置く |
| 依存 | `npm ci` は 30 秒ほどなので、始めに打つ。E2E は `.dev.vars` が無くても動く |
| Chromium | 入っているものを `PW_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium` で指す。`npx playwright install` は打たない |
| 文字コード | `LC_ALL=C.UTF-8` を付ける。無いと、日本語のファイル名を見る E2E が落ちる |
| 動画の証跡 | 変換の道具が足りないので撮らず、CI の `shots` に任せる |

E2E は、触った範囲のファイルを選んで次の形で回す。全件は 40 分ほど掛かるので CI に任せる。

```bash
LC_ALL=C.UTF-8 PW_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium npx playwright test e2e/home.spec.ts
```

変更と関係なく、環境のせいで落ちるものが 2 つある。

- `scripts/test/review.test.ts` の「::1 で待ち受けているポートを挙げる」: 環境に IPv6 が無い
- `e2e/cast.spec.ts` の一部: Node から `cast.localhost` の名前を引けない。ブラウザからは開ける

## 個人の設定に頼らない

`~/.claude` の指示・フック・設定はクラウドに届かない。手元のフックが受け持っていたものは、次のとおり扱う。

- **秘密情報のコミット**: GitHub の push protection が止める。形の決まっていない秘密は止まらないので、
  コミットの前に差分を読む
- **投稿の署名**: `AGENTS.md` の「共通の核」11 の指示に留める
- **許可**: リポジトリの `deny` と `ask` は届く。`allow` は効かないことがあるが、自動モードでは普段の検証の
  コマンドは確認なしで通った
- **`next-task` スキル**: リポジトリの設定からは入らない。claude.ai のアカウントに `shinyaoguri/claude-plugins` の
  `repo-standards` を足すか、無ければ `AGENTS.md` の「次に着手する Issue の選び方」の手順をそのままたどる
