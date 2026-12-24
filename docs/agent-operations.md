# エージェントの操作の方針

コーディングエージェント (Claude Code・Codex など) が、このリポジトリで確認なしに進めてよい操作・
人に確かめてから行う操作・行わない操作の正本。`AGENTS.md` から参照する。決めた経緯は ADR 0141。
ツールの設定 (Claude Code の `.claude/settings.json`) はこの方針を写したもので、方針の正本ではない。
設定に無い書き方のコマンドでも、方針は同じに当てる。

## 前提: 本番へ届く経路は PR の merge だけ

main への merge は、CI / Deploy の `deploy` ジョブが本番 (Cloudflare Workers) へ出す。持ち主が `DEPLOY_MODE` を
`scheduled` にしている間は、merge した分を日次の反映枠が出す (ADR 0147)。日次の
`release.yml` が本番に出た SHA に版のタグと GitHub Release を打つ (ADR 0049)。急ぐときの
`release:now` ラベルも、merge の CI が deploy まで成功したのを起点に出る。どれも merge を契機に動く
自動の処理で、人もエージェントも手で起こさない。そのため、次の 2 つを分ける。

- **merge (自動の公開の契機)**: 可逆な変更の PR を `gh pr merge <番号> --auto --squash` で
  CI green を待って入れるのは、通常の開発の流れ。検査 (`ci-gate`) を通ったものだけが本番へ出る
- **手動の公開操作**: 手元から本番を変える (`wrangler deploy` など)、Release やタグを手で作る、
  ワークフローを手で起こす。検査を経ずに本番や版が変わるので、エージェントは行わない。
  緊急反映 (`Scheduled deploy` の手動起動) は検査を通った SHA しか出せないが、凍結と反映枠を越えるので、
  同じくエージェントは行わない。反映のしかたと凍結を決めるリポジトリ変数 (`DEPLOY_MODE`・`DEPLOY_FREEZE`) も
  変えない。人が行うものは [operations.md](operations.md) に手順がある (緊急反映・凍結・secret の入れ替えなど)

## 区分

| 区分 | 意味 | 例 |
|---|---|---|
| 通常 | 確認なしで進めてよい。結果が手元か、PR と検査の内側に留まる | 読む・調べる (`git log`・`gh pr view`)、手元の検証 ([開発ガイドの「コマンド」](development.md#コマンド))、自分のブランチへの commit と push、Issue と PR の起票・編集、可逆な変更の PR の auto-merge |
| 要確認 | 人に確かめてから行う。共有の状態や履歴を消す、検査を経ずに本番や版に届きうる、本番のデータを読む | force push、`git stash drop` / `clear` (stash は全 worktree で共有)、CI の再実行 (main の `deploy` の再実行は手動のデプロイと同じ)、`release:now` ラベル、研究用の統計の書き出し (`npm run stats:export`)、不可逆な変更 (データを消すマイグレーションなど) の PR の merge |
| 禁止 | エージェントは行わない | 手動のデプロイと巻き戻し (`npm run deploy`・`wrangler deploy` / `versions` / `rollback`)、本番の secret・D1・R2 を変える (`wrangler secret`・`d1 execute`・`d1 migrations apply --remote`・`r2 object delete`)、手動のリリースとタグ (`gh release`・タグの push)、ワークフローの手動起動 (`gh workflow run`。緊急反映を含む)、`dev-infra`・`beta` の承認と、Dev・Beta のトークンの発行 (ADR 1190・1249)、反映のしかたと凍結の変更 (`gh variable set DEPLOY_MODE` / `DEPLOY_FREEZE`)、main への直接の push や検査の迂回、リポジトリの削除 |

「要確認」は、操作のたびにその場で人の了承を得る。ツールの確認の画面が出るかどうかに頼らず、
画面が出ないツールや許可モードでも会話で確かめてから行う。

## 代表例と設定の照合

代表的なコマンドについて、方針の区分と Claude Code の設定の判定を並べる。
`scripts/test/agent-operations.test.ts` (`npm test`) がこの表を読み、次を確かめる。

- 判定の列が、いまの `.claude/settings.json` から出る判定と一致する
- 区分と判定が食い違わない — 通常は `ask` / `deny` でない、要確認は `ask` か `deny`、禁止は `deny`。
  設定で止められず食い違いを残す行は、補足に「指示だけ」と書いて理由を添える

設定を変えたらこの表も直す (直さないと `npm test` が落ちる)。判定の意味は次のとおり。規則は
deny → ask → allow の順に見て最初に当たったものになり、`&&` や `;` でつないだコマンドは部分ごとに
見ていちばん強いものになる。

- `allow`: 確認なしで走る
- `ask`: 確認が出る (許可モードによっては出ない。下の「Claude Code」)
- `deny`: 拒む。許可モードに関わらない
- `無し`: どの規則にも当たらない。許可モードに従う (既定のモードでは確認が出る)

| コマンド | 区分 | Claude Code | 補足 |
|---|---|---|---|
| `npm test` | 通常 | `allow` | |
| `npm run lint` | 通常 | `allow` | |
| `npm run test:e2e` | 通常 | `allow` | |
| `npx wrangler dev` | 通常 | `allow` | 手元の開発サーバ |
| `git commit -m wip` | 通常 | `allow` | |
| `git push -u origin chore/791-agent-ops-policy` | 通常 | `allow` | 自分のブランチへの fast-forward |
| `gh pr merge 123 --auto --squash` | 通常 | `allow` | 可逆な変更の PR。本番へは CI の `deploy` が出す |
| `git push --force-with-lease origin chore/x` | 要確認 | `ask` | |
| `git push -f origin chore/x` | 要確認 | `ask` | |
| `git push origin +chore/x` | 要確認 | `ask` | |
| `git stash drop` | 要確認 | `ask` | stash は全 worktree で共有 |
| `git stash clear` | 要確認 | `ask` | |
| `gh run rerun 123 --job 456` | 要確認 | `ask` | PR の CI の再実行と main の `deploy` の再実行を見分けられないので、どちらも確かめる |
| `gh pr edit 123 --add-label release:now` | 要確認 | `ask` | |
| `npm run stats:export -- --month 2027-01` | 要確認 | `ask` | 本番の研究用の D1 を読む (ADR 0126) |
| `npm run deploy --workspace @p5stage/web` | 禁止 | `deny` | |
| `npx wrangler deploy` | 禁止 | `deny` | `--dry-run` も含めて拒む |
| `cd apps/web && npx wrangler deploy` | 禁止 | `deny` | つないだコマンドも部分ごとに見る |
| `npx wrangler versions upload` | 禁止 | `deny` | 最新の版を本番の版とずらす (ADR 0088) |
| `npx wrangler rollback` | 禁止 | `deny` | |
| `npx wrangler secret put GITHUB_CLIENT_SECRET --cwd apps/web` | 禁止 | `deny` | |
| `npx wrangler d1 execute p5stage --remote --command "SELECT 1"` | 禁止 | `deny` | `--local` も含めて拒む |
| `npx wrangler d1 migrations apply p5stage --remote --cwd apps/web` | 禁止 | `deny` | 本番のマイグレーションは `deploy` ジョブだけが当てる (ADR 0105) |
| `gh workflow run release.yml` | 禁止 | `deny` | |
| `gh workflow run scheduled-deploy.yml -f reason=x` | 禁止 | `deny` | 緊急反映は人が起こす (ADR 0147) |
| `gh workflow run deploy-dev.yml` | 禁止 | `deny` | Dev の配り直しも人が起こす (ADR 1190) |
| `gh workflow run deploy-beta.yml` | 禁止 | `deny` | 本番の D1 に移行が当たる (ADR 1249) |
| `gh release create v0.9.0` | 禁止 | `deny` | |
| `git push --tags` | 禁止 | `deny` | |
| `git push origin refs/tags/v0.9.0` | 禁止 | `deny` | |
| `gh repo delete` | 禁止 | `deny` | |
| `git push origin v0.9.0` | 禁止 | `allow` | 指示だけ。タグ名とブランチ名をコマンドの文字列から見分けられない |
| `git push origin main` | 禁止 | `allow` | 指示だけ。GitHub の ruleset が拒む (PR が要る) |
| `gh pr merge 123 --admin` | 禁止 | `allow` | 指示だけ。GitHub の ruleset が拒む (bypass できる人がいない) |
| `npm --workspace @p5stage/web run deploy` | 禁止 | `無し` | 指示だけ。書き方を変えると deny の形に当たらない |
| `gh variable set DEPLOY_FREEZE --body x` | 禁止 | `無し` | 指示だけ。凍結と `DEPLOY_MODE` は持ち主が変える。止める規則は設定にまだ無い |
| `./scripts/deploy-web.sh` | 禁止 | `無し` | 指示だけ。スクリプトの中のコマンドは照合されない |
| `gh api -X POST repos/shinyaoguri/p5stage/releases` | 禁止 | `無し` | 指示だけ。`gh api` は `gh release` の deny を通らない |

## 強制できる範囲

| 仕組み | 効く相手 | 強制できるもの | 指示に留まるもの |
|---|---|---|---|
| GitHub の ruleset (`main-protection`) | すべてのツールと人 | main への直接の push・force push・削除、`ci-gate` を通らない merge (bypass できる人を置いていないので `--admin` でも越えられない) | タグ (ruleset の対象はブランチだけ)、Release の作成、ワークフローの手動起動、PR のブランチの force push |
| Claude Code の `.claude/settings.json` | Claude Code | 上の表で `deny` のコマンド。`ask` は既定の許可モードで確認を出す | 書き方を変えた同等のコマンド (表の「指示だけ」)、確認を省く許可モードでの `ask` と `無し` |
| Codex | Codex | 無し (リポジトリに設定を置いていない) | すべて |

資格情報の有無は強制に数えない。本番を変える操作には Cloudflare の資格情報が要り、CI の secret は
Actions の中にしか無いが、メンテナの手元で `wrangler login` してあれば、手元のエージェントからも届く。
`gh` は利用者の権限 (メンテナなら admin) で動くので、ruleset の外の操作 (Release・タグ・
`gh workflow run`・`gh api`) は止まらない。

### Claude Code

- `.claude/settings.json` はリポジトリで共有する設定。規則は個人の設定 (`.claude/settings.local.json`
  とユーザの設定) と合わせて deny → ask → allow の順に見るので、個人の allow ではこのファイルの
  deny と ask を外せない。このファイルに個人の権限や資格情報を書かない
- 照合はコマンドの文字列だけで、意味は見ない。`Bash(<語>:*)` は前方一致 (語の切れ目まで)、
  それ以外の `*` は任意の文字列。`npm run` が中で呼ぶコマンドやスクリプトの中身は照合されない
- deny は許可モードに関わらず効く。ask と、どの規則にも当たらないコマンドは許可モードに従い、
  確認を省くモード (`bypassPermissions` など) では確認なしで走りうる。止めたいものは deny に書く
- 上の挙動は Claude Code 2.1.348 の実装で確かめた。照合のテストは同じ規則を写して判定する
  (版が進んで照合の仕方が変わったら、テストの `verdict` も直す)
- 設定を弱める変更 (deny や ask を消す・allow を広げて deny の外を通す) は、PR に理由を書き、
  この文書の表と ADR 0141 を合わせて直す

### Codex

- Codex は `AGENTS.md` を読むので、この文書への参照で方針は届く
- リポジトリに Codex の設定は置いていない。承認やコマンドの制限を設定で持たせる形式を、この方針を
  決めた時点で公式のドキュメントから確かめられなかったため (推測の設定のキーは置かない)。そのため
  Codex では方針はすべて指示に留まり、止まるのは上の GitHub の ruleset が拒むものだけ。
  確かめられたら、上の表と照合できる形で足す

### ほかのツール

`AGENTS.md` を自動で読まないツールは、作業の前に `AGENTS.md` とこの文書を読ませる
(CONTRIBUTING.md の「コーディングエージェントで作業する場合」)。
