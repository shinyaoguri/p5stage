# デプロイと運用

本番 (Cloudflare Workers) へのデプロイと、Worker に入れる設定。手元の開発は
[development.md](development.md) を参照。

> **現行の手順と移行計画**　[ADR 1145](decisions/1145-environment-promotion.md) は
> Dev → Beta → Production の移行先を定める。移行後は運営者が Beta で確認した SHA を
> 指定した昇格 PR をマージする。#1147 の切り替えまでは、通常のマージが
> 本番へ届く以下の運用が続く。設計の採用だけでは反映先は変わらない。
>
> **Beta の保存先は本番と共通にする** ([ADR 1214](decisions/1214-beta-shares-production-data.md))。
> 設定ファイルは本番と同じ D1・R2・Durable Objects・OAuth アプリを指す (#1215)。
> **Beta 専用の D1・R2・OAuth アプリは作らない。Beta への配信と書き込みは、本番のデータに届く。**

## Beta と本番への昇格を予行する

運営者が GitHub Actions で次の順に操作する (#1162)。**どちらも予行専用**。
Cloudflare の設定や配信、PR 作成、タグ付けは行わない。環境別のブランチや SHA の手入力は不要。

1. **Beta の候補を決める。** `main` 先端の CI / Deploy が成功したら、
   [Promote to Beta (予行)](https://github.com/shinyaoguri/p5stage/actions/workflows/promote-beta.yml)
   の Run workflow で `main` を選ぶ。起動時のコミットを Dev 用と Beta 用にビルドする。
   完了後に Summary で対象のコミット、CI へのリンク、両環境の Worker 名と検査結果を確認する。
2. **本番に進める版を確認する。**
   [Promote to Production (予行)](https://github.com/shinyaoguri/p5stage/actions/workflows/promote-production.yml)
   も Run workflow で `main` を選ぶ。直近の Beta の予行で確定した版を本番用にビルドする。
   Summary の昇格 PR 案で、対象コミットと Beta の実行記録が手順 1 と一致することを確認する。
   ここで予行は完了する。表示されたファイルを手でコミットしない。

例えば Beta で B を確認中に `main` が C に進んでも、本番候補は B のまま。
最新の Beta が実行中・失敗・取消の場合、以前の成功版は使わない。凍結中や再実行、
CI の記録が変わった場合も停止する。原因を解消し、対象の CI が初回で成功した版で
Run workflow から新しく始める。Beta の候補を替える場合は手順 1 に戻る。

予行では環境設定と生成物を照合し、空の SQLite に移行 SQL を適用する。設定・依存関係、
生成物、移行ファイルのハッシュは実行ごとの記録。実際の Dev・Beta での利用確認、
稼働中の D1 からの移行と旧画面の互換性は別途確かめる。#1147 で旧経路を閉じてから、
実際の Beta の合格記録を基に昇格 PR を作り、運営者のマージで指定した版だけを本番へ配る。
予行の記録は実際の昇格に使えない。

## 環境別の設定を検査する

[ADR 1146](decisions/1146-worker-environments.md) の Dev には CI を通った main が自動で出る
([手順](#dev-へ自動で配信する))。Beta は未開設で、
開設の手順は [Beta を開設して配信する](#beta-を開設して配信する) にある。
Dev の本体は、`apps/web/wrangler.dev.jsonc` の `DEVELOPER_GITHUB_IDS`（GitHub 数値 ID の
カンマ区切り）に載る開発者だけが使える (#1189)。追加・削除は PR で行い、Dev に配信されると効く。
空・不正な値は設定の検査で落ち、配信されても誰も入れない。開発者以外に返すのは、ログインの往復、
配信中の版 (`/api/revision`)、公開済みの静的ファイルと「開発者専用」の案内だけ。指定を外れた本人には、
自作の退避 (作品の ZIP・ステージの詳細) が残る。素材と Cast のホストには本体の Cookie が届かないので、
素材は URL を知る人へ配り、Cast は画面だけを配ってデータを本体の API で判定する。
開放した後の Beta は招待不要で、公開作品の閲覧や制作・保存の認証条件は本番と同じ
([ADR 1136](decisions/1136-open-beta.md))。開放するまでは、Dev と同じ指定の開発者だけが使える (#1249)。
ステージの閲覧と制作は別々に段階を管理する (#1137)。制作の段階を戻す前に、
対象の環境で作者としてログインし、ステージの詳細にある「手元に保存」から
模型の設定 (JSON) と各 GLB をダウンロードできることを確認する。編集中に保存を
拒否された場合は、画面を閉じる前に「手元に保存」から未保存の設定と素材を保存する。
Dev のデータはほかの環境に引き継がれない。Beta は本番と同じデータを扱う (ADR 1214)。
消すと同じ画面から元に戻せない操作 (作品やスタジオの削除など) は、Beta では受け付けない (#1235)。
初回の公開範囲の変更は Beta 検証後に行う (#1168)。

Beta を閉じるときは、`apps/web/wrangler.beta.jsonc` の `BETA_CLOSED` を `"true"` にして配信する (#1236)。
画面は本番の同じパスへ移り、API は断る。**ブラウザに残った未保存の下書きは本番へ移らない。** 閉じる知らせには
`https://beta.p5stage.org/edit` を添え、そこで下書きを手元に保存できることを書く。再び開くには `"false"` に戻して
配信する。急いで閉じる経路は #1147 と #1141 で決める。
**先行機能の印 (`required_feature`) が付いた作品とステージが残っていないことも、閉じる前に確かめる** (#1237)。
残っていると、本番でも開けない。

スタジオの段階は参加 (`studioParticipation`) と主催 (`studioHosting`) に分かれる (#1172)。

- **主催だけを戻す**: 開設・編集・招待・公開などの広げる操作が止まる。既存のスタジオの閲覧・参加・
  提出は続き、主催にはメンバーを外す・範囲を狭める・受付を閉じる・削除するが残る。
  閉じた受付や狭めた範囲は、段階を進めるまで元に戻せない
- **参加を戻す**: 主催の段階に関係なく、スタジオのページと API がすべて止まり、ナビ・トップの棚・
  検索にも出ない。所属・提出の記録は消えず、段階を進めると元の状態で戻る。提出した作品は作者の
  ものなので、作品ページ・エディタ・ZIP のダウンロードは続けて使える。所属者だけに見せている
  ライブ (接続・作業中の画像・編集中の版・自動で始まる回) も止まる (#1182)。公開作品の外へのライブは
  スタジオに依存しないので続く

参加を戻す前に、進行中の授業や締切が無いことを主催に確かめ、対象の環境で提出した作品を
作者として開けることを確認する。スタジオ専用の定期処理は無い。提出した版の保護と古い通報の
回収は預かった記録を守る処理なので、段階を戻しても止めない。

ライブの段階は視聴 (`liveViewing`) と配信 (`liveBroadcasting`) に分かれ、配信には両方が要る (#1182)。

- **配信だけを戻す**: ライブを新しく始められなくなる。スタジオに自動で見せる回と、リアクションの受付を
  入れることも止まる。視聴の入口、ライブを終える・スタジオに見せない・受付を切る操作は残る
- **視聴を戻す**: 配信の段階に関係なく、ライブがすべて止まる。棚・「ライブ」の並び・カードと作品
  ページの印が消え、閲覧者の接続を断る。作品は「ライブでない作品」として残り、見える版は作品の顔に戻る

どちらを戻しても、エディタでの制作と保存は続けられる。配信中に戻した版が反映されても、その瞬間には
切らない。**続いている回は、作者の次の保存・操作・繋ぎ直しで終わり**、そのときの保存は作者以外へ
流れない。作者が何もしなければ、エディタを閉じるまで続く。すぐに止めたいときは、段階を戻すだけでなく
作者にも知らせる。新しい閲覧者と新しい回は、反映された直後の要求から断る。#1182 を含まない版で
繋いだままの作者は、次に繋ぎ直すまで判定できないので、戻すのは #1182 の反映から時間を置いてからにする。
消し忘れたライブの旗と作業中の画像を片付ける定期処理は、見せる範囲を狭める処理なので段階に関係なく動く。

Cast の段階は `castPerforming` の 1 つで、ステージの閲覧・制作とは独立 (#1203)。戻すと、Cast の画面は
案内だけになり、Cast からの本体の API と、ステージの画面にある「Cast で開く」が止まる。
**開いたままの Cast の画面は消えない。** 次の操作や読み直しから断る。戻す前に、上演や展示の最中でないことを
確かめる。投影 (#673) を実装した後に、進行中の映像・終了・暗転をどう残すかは
[ADR 0081 の追記](decisions/0081-cast-architecture-and-isolation.md)に従う。

表には未作成のリソースも含む。以下の検査はリソースを作成せず、配信もしない。
検査は、Beta のデータと認証の接続先が本番と一致し、Dev の接続先が本番と重ならないことを確かめる。

| 用途 | Dev | Beta | Production |
| --- | --- | --- | --- |
| web Worker | p5stage-web-dev | p5stage-web-beta | p5stage-web |
| preview Worker | p5stage-preview-dev | p5stage-preview-beta | p5stage-preview |
| 本体 | dev.p5stage.org | beta.p5stage.org | p5stage.org |
| 素材 | assets-dev.p5stage.org | assets-beta.p5stage.org | assets.p5stage.org |
| Cast | cast-dev.p5stage.org | cast-beta.p5stage.org | cast.p5stage.org |
| 共有の実行先 | preview-dev.p5stage.org | preview-beta.p5stage.org | preview.p5stage.org |
| 作品別の実行先 | `s-{key}-dev.p5stage.org` | `s-{key}-beta.p5stage.org` | `s-{key}.p5stage.org` |
| 上演別の実行先 | `c-{key}-dev.p5stage.org` | `c-{key}-beta.p5stage.org` | `c-{key}.p5stage.org` |
| D1 | p5stage-dev | p5stage (本番と共通) | p5stage |
| R2 の版・ライブ画像 | p5stage-content-dev | p5stage-content (本番と共通) | p5stage-content |
| R2 の素材 | p5stage-assets-dev | p5stage-assets (本番と共通) | p5stage-assets |
| Durable Objects を動かす Worker | p5stage-web-dev | p5stage-web (本番の Worker) | p5stage-web |
| OAuth の Worker secret | `DEV_GITHUB_CLIENT_SECRET` | `GITHUB_CLIENT_SECRET` (本番と同じ値) | `GITHUB_CLIENT_SECRET` |

開設前に以下を確認する ([ADR 1155](decisions/1155-flat-subdomains.md))。

- **DNS と TLS**　既存のプロキシ付きワイルドカード DNS と `*.p5stage.org` をカバーする
  有効な証明書を確認する。固定名に加えて、作品と上演の鍵を使ったホストでも名前解決と
  HTTPS 接続を試す。次の末尾一致パターンは Worker Route 専用で、DNS や証明書には指定しない。
- **web**　本体・素材・Cast は Custom Domain を設定する。本番のルートを維持し、
  Dev・Beta の各ホストには `cast-beta.p5stage.org/*` などの個別 Route を置く。
  Custom Domain だけだと preview のワイルドカードが先に適用される (#788)。
- **preview**　共有の実行先には Custom Domain を置く。Dev は `*-dev.p5stage.org/*`、
  Beta は `*-beta.p5stage.org/*`、本番は `*.p5stage.org/*` を使う。各環境で本体・素材・Cast が
  対応する web に、共有・作品別・上演別の実行先が対応する preview に届くことを確かめる。
  別環境からの埋め込み、旧形式、鍵の不正な名前でランナーを使えないことも確認する。
- OAuth アプリは Dev 専用のものと、本番・Beta 共通のものの 2 つ。各本体の HTTPS URL に
  `/api/auth/callback` を付けて完全一致で登録し、サブドメインを広く許す wildcard matching は使わない。
  設定は callback ごとにあり、以前からある callback では有効なままのことがある
  ([GitHub の説明](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps))。
  **Beta の callback を足すときに、本番の callback でも無効になっているかを確かめる。** 同じドメインの
  `s-*`・`c-*` で他人のコードが動くため。
- Beta の Worker の `GITHUB_CLIENT_SECRET` には、**本番の Worker に入っているものと同じ値**を入れる。
  トークンの暗号鍵の元になる (ADR 0009) ので、同じアプリの別の secret だと、ログインはできても互いの
  トークンを開けず、Gist への同期が止まることがある。入れ替えるときは本番と Beta を続けて替える。
- Dev の D1 と OAuth の公開 ID は発行後に `UNPROVISIONED_…` と置き換える。secret は
  使う Worker だけに置く。本番の利用者や作品を Dev に複製しない。Gist の照合は #1148。
- Durable Objects と alarm は、Dev は自分の web Worker、Beta は本番の web Worker のクラスに結び付ける (`script_name`)。
  Beta から繋いだライブは、繋いだときに Beta の Worker が下した公開の段階の判定に従う。Beta の段階を戻しても、
  繋いだままの接続には繋ぎ直すまで効かない (ADR 1214 の追記)。レート制限の番号は
  stats を含め重複させない。Dev・Beta の Cron、研究用の送信・受け口、閲覧集計、Web Analytics
  は無効。Worker ごとにログを分ける。DNS・事業者障害、共用アカウントの費用・上限は別途監視する。

リポジトリのルートで次を実行する。Dev を試す場合は両方の `beta` を `dev` に替える。
各ビルドが同じ出力先を使うので、環境間でビルドディレクトリを持ち回らない。

```sh
node scripts/check-environments.ts
P5STAGE_TARGET=beta npm run build --workspace @p5stage/web
node scripts/check-environments.ts --built beta
npm test -- scripts/test/environments apps/web/test/environment apps/preview/test/environment
```

最初の検査は設定ファイル、`--built` は Astro の出力も照合する。preview の入力は
`apps/preview/wrangler.beta.jsonc` などを明示する。**既定の設定には現在も本番の接続先がある**。
手元の通常の出力へ戻すには、環境指定を付けずに `npm run build --workspace @p5stage/web` を実行する。

#1147 の配信ジョブでは、例として Beta なら `node scripts/check-environments.ts --ready beta`
を移行や配信より前に実行し、失敗したら中止する。未発行のままでは必ず失敗する。GitHub Environment
から `DEPLOY_ENVIRONMENT` (dev / beta)、`DEPLOY_DATABASE_ID`、`DEPLOY_OAUTH_CLIENT_ID`、
`DEPLOY_TOKEN_NAME` (`DEV_CLOUDFLARE_API_TOKEN` / `BETA_CLOUDFLARE_API_TOKEN`) を渡す。
検査に秘密の値は不要。参照名は実際のトークン選択にも使う。名前だけでは secret の中身の
取り違えを検出できないため、発行時に本番へ書けない権限であることを確認する。

### Dev を初めて開設する

1. **保存先**　上表の Dev 用 D1 と R2 だけを用意する。既存の名前は作り直さず、
   D1 の ID とバケット名を `apps/web/wrangler.dev.jsonc` と照合する。
   R2 は両方とも r2.dev を無効にし、カスタムドメインを付けない。
2. **認証**　Dev 専用の GitHub OAuth App のホームを `https://dev.p5stage.org` に、
   戻り先を `https://dev.p5stage.org/api/auth/callback` だけにする。ワイルドカードと
   Device Flow は無効。公開 Client ID を Dev の設定に記録する。
3. **配信元**　GitHub Environment `dev` の許可規則をブランチ `main` 1 件に限定する。
   上記の4変数を登録する。トークンの参照名だけでは配信できない。
   環境の設定を読める GitHub CLI で次を実行する。最後の検査はブランチ規則と
   公開変数を GitHub から読み、手元のビルドと照合する。secret の有無や権限は判定しない。

   ```sh
   P5STAGE_TARGET=dev npm run build --workspace @p5stage/web
   npm run build:client --workspace @p5stage/preview
   node scripts/check-environments.ts --github dev
   ```

4. **配信権限**　[Workers の権限表](https://developers.cloudflare.com/workers/authorization/)
   に沿って初回作成、Route 設定、既存 Worker 更新の対象を確認する。D1 移行の
   Account / D1 / Edit は本番 DB にも届く。Dev の通常ジョブに本番用トークンや
   同じ範囲の権限を渡さない。接続先の検査だけでは権限を分離できない。
   分離を確認するまではここで止める。
5. **初回配信と確認**　#1147 の CI 経路で同一 SHA の preview、Dev D1 の移行、web の順に進める。
   preview には `apps/preview/wrangler.dev.jsonc` を指定する。移行失敗時は web を出さない。
   OAuth の Client Secret は Dev の web Worker だけに `DEV_GITHUB_CLIENT_SECRET` として設定する。
   未ログインの人と指定外の人には、本体の画面と API が 403 を返すことを確かめる
   (Beta も、開放するまでは同じ)。
   ログインの転送先と Client ID、実行先の親オリジン、
   本番の配信先の維持も確かめる。開設前も本番 preview が未知のホストに 404 を返すため、
   404 だけで環境分離の成功を判断しない。

### Dev の開設と移行を手で起こす

[ADR 1160](decisions/1160-dev-infra.md) の専用経路。**運営者が対象を確認してから起動する**。起動した後の承認は無い
([ADR 1268](decisions/1268-dev-migration-guard.md))。
普段の移行は次節の自動配信で行い、この経路は初回の開設と復旧だけに使う。

1. GitHub の Settings → Environments を開く。`dev` と `dev-infra` はともにブランチ `main` だけを許可する。
   `dev-infra` に Required reviewers は付けない (付けると、移行のたびに承認待ちで止まる)。
   `dev-infra` の `DEPLOY_ENVIRONMENT` は `dev-infra`、`DEPLOY_TOKEN_NAME` は
   `DEV_INFRA_CLOUDFLARE_API_TOKEN`、D1 と OAuth の公開 ID は Dev とそろえる。
2. 以下の値を **dev-infra の Environment secrets だけ**に登録する。リポジトリ共通や通常の
   dev には登録しない。値は Issue・チャット・ログに貼らない。
   - `DEV_INFRA_ACCOUNT_ID` は p5stage.org を管理する Cloudflare アカウントの ID。
   - `DEV_INFRA_CLOUDFLARE_API_TOKEN` はこの作業専用の短命なトークン。本番のトークンは流用しない。
     Dev D1 への移行に D1 Edit、初回はさらに Worker 新規作成に Workers Admin、
     p5stage.org に限定した Zone Read と Workers Routes Write が必要。
     [Cloudflare の権限表](https://developers.cloudflare.com/workers/authorization/) と照合する。
     D1 単独移行では Workers・ルートの編集権限を付けない。
   - 初回だけ、GitHub の Developer settings → OAuth Apps → p5stage (Dev) で Client Secret を
     発行し、`DEV_GITHUB_CLIENT_SECRET` に登録する。ローカル用・本番用の値は使わない。
3. 対象の main の CI / Deploy 成功を確認する。Actions → Dev infrastructure → Run workflow で
   ブランチ main、先端の40桁の SHA、操作を指定する。起動する前に、対象コミットの設定・ワークフロー・
   移行ファイル・依存関係の差分を確かめる。初回は `bootstrap`、既存の Dev の
   D1 だけを移行するときは `migrate` を選ぶ。移行だけを行う場合は現行 web が引き続き使えることを確かめる。
4. 起動すると、接続先が Dev だけであることを照合してから適用まで続けて進む。main の先端が指定した SHA から
   進んでいたときと、凍結中は、何も変えずに止まる。
5. 初回開設の後は成否にかかわらず、広い権限を持つ API トークンを失効させ、Environment からトークンと
   一時登録した OAuth secret を削除する。D1 Edit だけの期限付きトークンは、自動配信のために残す。成功後も Worker の OAuth secret と OAuth App 側の有効な鍵は維持する。
   web に届く前に失敗し、新しい鍵が未使用と確認できた場合はその鍵も失効させる。
   実行途中で失敗したら Worker・Route と適用済み移行を確認する。再実行ボタンは使わず、
   必要な修正を PR にしてから改めて起動する。Dev web が作成済みなら初回開設を繰り返さない。
6. 初回の確認は、前節のホスト別の照合に加えて、ログイン開始が Dev の Client ID と
   `https://dev.p5stage.org/api/auth/callback` を指定することを確かめる。
   #1147 に実行 URL、SHA、確認できた接続先と未確認事項を記録する。

### Dev へ自動で配信する

[ADR 1190](decisions/1190-dev-auto-deploy.md)。main の CI / Deploy が終わると `Deploy Dev` が起き、
必要な検査を全部通った最新の版を Dev に配る。本番への反映とは別の経路で、本番の資格情報は使わない。

**普段の操作は無い。** D1 の移行がある版も、移行 → preview → web まで続けて進む。途中で main が進んでも、配るのは
はじめに決めた版で、進んだ分は次の run が配る。凍結 (`DEPLOY_FREEZE`) の間は Dev にも配らない。

**移行が本番と Beta の D1 に当たらないことは、毎回の照合で守る**
([ADR 1268](decisions/1268-dev-migration-guard.md))。移行のトークンは本番と Beta の D1 にも届くので、次の 3 つが
そろうまで移行を始めない。1 つでも外れたら、何も当てずに失敗する。

| 照合 | 見る場所 |
|---|---|
| Dev の D1 の ID が、本番・Beta・統計の D1 のどれとも違う | リポジトリの設定 (`wrangler*.jsonc`) |
| 設定の ID が、登録した `DEPLOY_DATABASE_ID` と同じ | GitHub Environment `dev-infra` |
| その ID のデータベースの名前が `p5stage-dev` である | Cloudflare |

「D1 が一致しません」や「環境設定が一致しません」で落ちたら、照合を外さず、設定と登録のどちらが違うかを直す。

**承認を外すときの順番 (1 度だけ)。** #1268 の変更が Dev に出てから、Settings → Environments → `dev-infra` で
Required reviewers のチェックを外して保存する。ブランチの規則 (`main` だけ)・変数・secret は変えない。先に外すと、
古い版の検査が承認の設定を求めて、Dev の配信が止まる。`beta` の Required reviewers は外さない。

**資格情報の登録と更新。** 値は GitHub の Settings → Environments に直接入れ、Issue・チャット・ログに貼らない。

| Environment | secret | 中身 |
|---|---|---|
| `dev` | `DEV_CLOUDFLARE_API_TOKEN` | `p5stage-web-dev` と `p5stage-preview-dev` の 2 つだけを Editor で許すトークン。D1・R2・ルート・他の Worker の権限は付けない |
| `dev` | `DEV_ACCOUNT_ID` | p5stage.org を管理する Cloudflare アカウントの ID |
| `dev-infra` | `DEV_INFRA_CLOUDFLARE_API_TOKEN` | D1 Edit だけの、期限を付けたトークン。Workers とルートの権限は付けない |
| `dev-infra` | `DEV_INFRA_ACCOUNT_ID` | 同じアカウントの ID |

トークンは 2 つとも、利用者のトークンではなく
[Account API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) で作る
(Worker ごとに絞った権限を Wrangler で使うための条件)。`dev-infra` のトークンは本番の DB にも届くので、リポジトリ共通や `dev` には置かない。期限が切れたら同じ権限で
作り直して入れ替え、古いものを失効させる。

**止まったとき。** 再実行のボタンは使わない (`Deploy Dev` は再実行を拒む)。失敗したステップを見て直し、
Actions → Deploy Dev → Run workflow でブランチ main を選んで起こし直すか、次のマージを待つ。移行まで
成功していれば、次の run は配信から進む。binding の変更で権限が足りずに落ちたときは、
通常のトークンの権限を広げず、[手で起こす経路](#dev-の開設と移行を手で起こす) の扱いを #1147 で決める。

**出ている版は、手元のブラウザで `https://dev.p5stage.org/api/revision` を開いて確かめる。** Actions からは確かめない。
Cloudflare のボット対策が Actions からの接続を止めるため (#1207)。配信の失敗は、配信のステップの失敗で分かる。

**ルートと Custom Domain の変更は、自動では反映しない** (#1205)。配信では `routes` を外した設定を wrangler に
渡し、今あるルートに触れない。`wrangler.dev.jsonc` の `routes` が Dev の現行版から変わった版では、run に警告が
出て Summary にも載る。`dev` のトークンにゾーンの権限は足さず (本番のルートにも届く)、運営者が Cloudflare の
画面で、設定ファイルのとおりに直す。

### Beta を開設して配信する

[ADR 1249](decisions/1249-beta-deploy.md)。**Beta への配信は、本番の D1 への移行を伴う** (ADR 1214)。運営者が起動し、
承認したときだけ動く。初回の開設も 2 回目からの配信も、同じ `Deploy Beta` を使う。

**初回の準備。** 値は GitHub の画面に直接入れ、Issue・チャット・ログに貼らない。

1. **Dev を先に進める。** Beta に出せるのは Dev に出た版だけ。`Deploy Dev` が途中なら、終わるのを待つ
2. **OAuth アプリ**　本番用のアプリに `https://beta.p5stage.org/api/auth/callback` を足す。本番と Beta の両方の
   callback で wildcard matching が無効になっていることを確かめる
3. **GitHub Environment `beta`**　Settings → Environments で作る。許可するブランチは `main` だけ、Required reviewers は
   所有者 1 人だけにし、管理者の迂回 (Allow administrators to bypass) を無効、Prevent self-review はオフにする。
   Environment variables に次の 4 つを入れる

   | 変数 | 値 |
   |---|---|
   | `DEPLOY_ENVIRONMENT` | `beta` |
   | `DEPLOY_DATABASE_ID` | `apps/web/wrangler.beta.jsonc` の `database_id` |
   | `DEPLOY_OAUTH_CLIENT_ID` | 同じファイルの `GITHUB_CLIENT_ID` |
   | `DEPLOY_TOKEN_NAME` | `BETA_CLOUDFLARE_API_TOKEN` |

4. **Environment secrets**　`beta` にだけ入れる。リポジトリ共通には置かない

   | secret | 中身 |
   |---|---|
   | `BETA_ACCOUNT_ID` | p5stage.org を管理する Cloudflare アカウントの ID |
   | `BETA_CLOUDFLARE_API_TOKEN` | 初回だけの短命な Account API token。D1 Edit、Workers の Admin、p5stage.org に限った Zone Read と Workers Routes Write |
   | `BETA_GITHUB_CLIENT_SECRET` | **本番の Worker に入っているものと同じ値。** 初回だけ使う |

   Client Secret の控えが無ければ、GitHub にも Cloudflare にも表示し直す方法は無い。新しい Client Secret を発行し、
   [secret を替える手順](#secret-を入れる替える)で本番の Worker と `beta` の両方に入れる。**全員が再ログインになる**
   ので (ADR 0009)、時期を選ぶ

**配信する。**

1. Dev で確かめた版の SHA を `https://dev.p5stage.org/api/revision` で控える
2. Actions → Deploy Beta → Run workflow でブランチ `main` を選び、控えた SHA を入れる。空なら、いま Dev に出ている版になる
3. run の Summary で、対象の SHA・本番と Beta の現行版との差分・本番の D1 に当たる移行を確かめる
4. Review deployments で `beta` を承認する。巻き戻せる時点が Summary に残り、移行 → preview → web まで進む

**初回の後。** 成否にかかわらず、広い権限のトークンを失効させ、`BETA_GITHUB_CLIENT_SECRET` を消す。
`BETA_CLOUDFLARE_API_TOKEN` は、`p5stage-web-beta` と `p5stage-preview-beta` の Editor と D1 Edit だけの期限付きの
トークンに入れ替える。途中で落ちたときは再実行のボタンを使わない。`p5stage-web-beta` がまだ無ければ、直してから
起動し直す。すでにあれば初回の開設としては止まるので、状態を #1147 に残して直し方を決める。

**開設したら確かめる。** 結果は対象の SHA と一緒に #1147 に残す。

- 開発者でログインでき、本番と同じ作品が並ぶ。未ログインの人と指定外の人には、画面も API も 403 を返す
- Beta で保存した作品が本番でも開き、Gist にも届く。本番で保存した分も、続けて Gist に届く
- ライブを始め、もう 1 つの画面で見える (Durable Objects は本番の Worker のものを使う)
- 実行 iframe・素材・Cast が Beta のホストだけを使う。戻せない操作は本番へ案内される
- 本番の表示・保存・ログインが変わらない

**開放する。** `apps/web/wrangler.beta.jsonc` の `BETA_OPEN` を `"true"` にする PR を出し、その版を Beta に配る。
それまでは `DEVELOPER_GITHUB_IDS` に載る開発者だけが使える。Dev と同じ指定にそろえる。

ルートの変更を自動で反映しないことと、版をブラウザで確かめることは、上の Dev と同じ。

## デプロイの流れ

main への push で GitHub Actions が Cloudflare Workers へデプロイする (既定。時刻をまとめる・止める方法は
下の「本番へ反映する時刻と凍結」)。PR では
`verify` ジョブの終盤で次のことをし、結果を PR にコメントする (本番のトラフィックは切り替えない)。

- preview (実行環境): `wrangler versions upload` で PR ごとの版を上げ、プレビュー URL を出す
- web (本体): **版を上げない** (#347 / ADR 0088)。`wrangler deploy --dry-run` で、アダプタが
  生成した設定を wrangler が読めて、アップロードする中身をまとめられるかだけを確かめる

**URL が出るのは preview (実行環境) だけで、web (本体) には出ない。** `p5stage-web` は
ライブ同期の Durable Object を持ち、Cloudflare は Durable Object を実装した Worker に
プレビュー URL を発行しない (ADR 0017 の申し送り。`preview_urls: true` を書いても出ない)。
版を上げて得られるものが「まとめられるか」の確かめだけなので、web は版を作らない
`--dry-run` で足りる。版を作らないので、Cloudflare の最新の版はいつも main の `deploy` が
出した本番の版にそろい、secret をそのまま入れられる (下記「secret を入れる・替える」)。
Durable Object の migration がある PR も同じように通る (`versions upload` では migration を
適用できず code 10211 で落ちていたが、版を上げないので関係しない)。

代わりに、Cloudflare の API でしか分からない失敗 (Worker の大きさの上限・バインディング先の
実在など) は PR では見えず、main の `deploy` で初めて出る。`deploy` は preview → stats →
D1 のマイグレーション → web の順なので、web だけが拒まれると新しい preview と D1 に古い web が
載った状態で残る (直し方は下の「反映が途中で落ちたとき」。ADR 0088 の影響)。PR での確認は次のとおり。

- 見た目: `e2e` ジョブが撮って PR に貼る画面の証跡 (静止画。Gyazo)
- 動き: 同じジョブが録画から作って貼るアニメーション WebP (#297)。手で触って確かめるのは
  手元の `npm run dev`
- preview の URL: 上がったことの確認用。単独で開いても本体の iframe から読まれる前提の
  プレースホルダが出るだけ

必要な設定 (未設定の間はデプロイ / プレビューをスキップする。CI は落とさない)。

| 種別 | 名前 | 用途 |
|---|---|---|
| secret | `CLOUDFLARE_API_TOKEN` | デプロイ・アップロード・D1 のマイグレーション適用 (**Account / D1 / Edit** の権限が要る。無いと migration が 7403 で落ち、本体 (web) をデプロイせずに deploy ジョブが失敗する — ADR 0105) |
| secret | `CLOUDFLARE_ACCOUNT_ID` | 同上 |
| variable | `CLOUDFLARE_WORKERS_SUBDOMAIN` | プレビュー URL の組み立て (`<alias>-<worker 名>.<subdomain>.workers.dev`)。公開 URL の一部なので secret ではなく variable |

preview の PR プレビューは `--preview-alias pr-<番号>` で PR ごとに固定の URL を使い、
`--var` で本体のオリジン (`PUBLIC_WEB_ORIGIN`) を web のプレビュー URL の名前に差し替える
(本番の本体を `frame-ancestors` に入れないため — ADR 0007)。web のプレビュー URL は
上のとおり実在しない (版も上げない) ので、組み立てただけの名前で、そこから本体を開くことはできない。

プレビュー URL は Cloudflare 側でオプトインが要る。独自ドメインを `routes` で宣言すると
`workers_dev` が false と推論され、既定ではプレビュー URL も発行されないので、
両 `wrangler.jsonc` に `preview_urls: true` を明示している。この設定はダッシュボードで
切り替えても次のデプロイで設定ファイルの値に戻るため、設定ファイル側が正本になる。

独自ドメインは各 `wrangler.jsonc` の `routes` に `custom_domain: true` で宣言してあり、
DNS レコードと証明書は初回デプロイ時に Cloudflare が作る。ダッシュボードでの手作業は要らない
(ゾーン `p5stage.org` が Cloudflare にあることが前提)。

## 本番へ反映する時刻と凍結 (#832 / ADR 0147)

反映の手順は `.github/workflows/deploy.yml` の 1 つで、起こし方が 3 つある。

| 契機 | いつ | 起こすもの |
|---|---|---|
| マージのたび (既定) | main への push の CI が検査を通った直後 | `ci.yml` |
| 日次の反映枠 | 毎日 5〜6 時 (日本時間)。前の反映からの分をまとめて出す | `deploy-clock.yml` → `scheduled-deploy.yml` |
| 緊急反映 | 人が起こしたとき (障害とセキュリティ対応だけ) | `scheduled-deploy.yml` の手動起動 |

どれを使うかはリポジトリ変数で決まる。変えるのは持ち主で、エージェントは変えない
([agent-operations.md](agent-operations.md))。

| 変数 | 値 | 効き目 |
|---|---|---|
| `DEPLOY_MODE` | 未設定・`immediate` | マージのたびに反映する |
| | `scheduled` | 日次の反映枠にまとめる |
| | それ以外 | `scheduled` とみなし、run に警告を出す (書き誤りで授業中に反映しないため) |
| `DEPLOY_FREEZE` | 未設定・`false`・`0`・`no`・`off` | 凍結しない |
| | それ以外 | 凍結する。マージのたびの反映も日次の反映枠も止める。理由を値に書いてよい |

`DEPLOY_MODE` と `DEPLOY_FREEZE` の組み合わせごとの動き。凍結は preview・stats・D1・web のすべてに効く。

| `DEPLOY_MODE` | 凍結 | main への push | 日次の反映枠 | 緊急反映 |
|---|---|---|---|---|
| `immediate` (既定) | なし | 反映する | しない | する |
| `immediate` (既定) | 中 | 検査だけ (`ci-gate` は通る) | しない | する |
| `scheduled` | なし | 検査だけ (`ci-gate` は通る) | 枠の中なら反映する | する |
| `scheduled` | 中 | 検査だけ (`ci-gate` は通る) | しない | する |

- **対象は「検査を全部通った main の SHA」のうち最も新しいもの。** 先端がまだ CI の途中か失敗なら、
  通っているものまでさかのぼる。反映済みの SHA と同じか、それより古いものは出さない
  (`scripts/deploy-plan.mjs`)
- **枠を過ぎて着いた反映は見送り、次の日の枠でまとめて出す。** 遅れた反映を通すと、授業やイベントの
  最中に当たりうる
- **日次の反映枠と凍結の間は、複数の PR が 1 回の反映にまとまる。** 先に本番へ出ている必要がある変更 (コードから列を
  外す → 列を落とすマイグレーション。ADR 0051) は、1 つ目が反映されたのを `https://p5stage.org/api/revision` で見てから
  2 つ目をマージする
- 同時に走る反映は 1 つ。進行中の反映は取り消されない。待てるのは 1 つで、3 つ目が来ると待っていた
  反映が取り消されるので、緊急反映を続けて起こさない
- PR の preview のアップロード (プレビュー URL) は本番のトラフィックを切り替えないので、凍結の対象外

### 日次の反映枠へ切り替える前に確かめる

**GitHub の schedule は時刻どおりに着かない。** 2026-12 の実績では、このリポジトリの日次の cron は 11〜20 時間
遅れて着いている。`deploy-clock.yml` は cron を 2 時間おきに 12 本並べ、枠の 5 時間前から枠の終わりまでに
着いた run が枠を待つ。それでも着く保証は無いので、切り替える前に到着の実績を見る。

1. 既定 (マージのたび) のまま 1 週間ほど置き、時計の到着を見る。UTC の 15〜21 時に着いた run が**毎日 1 本以上**
   あれば、切り替えてよい。無い日が続くなら切り替えず、起こし方を見直す (ADR 0147 の「検討して採らなかった案」)

   ```bash
   gh run list --workflow deploy-clock.yml --limit 100 --json createdAt -q '.[].createdAt'
   ```

2. 授業やイベントに当たらない時期に `DEPLOY_MODE` を `scheduled` にする。反映が朝に失敗していても対応できる日を選ぶ

   ```bash
   gh variable set DEPLOY_MODE --body scheduled
   ```

3. 次のマージで、CI の `deploy` が skip され `ci-gate` が通ることを見る
4. 翌朝、`Scheduled deploy` の run を見る。`plan` の注記に反映した SHA か、見送った理由が出る。反映したときは、
   `https://p5stage.org/api/revision` の `sha` が同じ SHA になっている

   ```bash
   gh run list --workflow scheduled-deploy.yml --limit 20
   ```

戻すときは `gh variable delete DEPLOY_MODE`。戻す前にマージした分は、次の main への push でまとめて出る。

`scheduled` の間は、**朝に `Scheduled deploy` の結果を見る**のを習慣にする。枠に 1 本も着かなかった日は何も起きず、
失敗の通知も来ない。

### 凍結を始める・終える

```bash
gh variable set DEPLOY_FREEZE --body "2027-01-20 の授業"
```

1. 上のコマンドで始める。**始めるのは、止めたい時刻より 1 時間は前にする。** 変数が読まれる時点は公式の文書に
   書かれておらず、すでに走っている run には効かないことがある
2. 走っている反映が無いことを見る。`CI / Deploy` の main の run と `Scheduled deploy` が動いていたら、終わるのを待つ
   (反映の途中で取り消さない。下の「反映が途中で落ちたとき」の状態になる)
3. 凍結中もマージは続けられる。検査は今までどおり走り、`ci-gate` も通る
4. 終えるときは消す

   ```bash
   gh variable delete DEPLOY_FREEZE
   ```

   凍結中にマージした分は、日次の反映枠なら次の枠で、マージのたびなら次の main への push でまとめて出る。次の push を
   待たずに出すなら、main の最新の `CI / Deploy` の run を、人が**全部のジョブごと**再実行する (`deploy` だけの再実行では、
   反映しないと決めた結果が残っていて出ない。再実行で変数が読み直されるかは公式の文書に無く、出なければ次の push を待つ)

### 緊急反映

**障害とセキュリティ対応だけに使う。** 凍結中でも枠の外でも出せるが、検査は省けない。直しも PR でマージし、main の CI が
検査を全部通った SHA だけを出せる。エージェントは起こさない (禁止の `gh workflow run` にあたる)。

1. 直しの PR をマージし、main の `CI / Deploy` の `ci-gate` が通るのを待つ
2. Actions の `Scheduled deploy` →「Run workflow」で、枝は `main` のまま理由を書いて起こす。`sha` を空にすると
   検査を全部通った最新、40 桁で指定するとその SHA を出す。**凍結中や `scheduled` の間は、まだ出していないほかの変更も
   一緒に出る** ので、直しまでの範囲を先に見る

   ```bash
   git fetch origin && git log --oneline "$(curl -s https://p5stage.org/api/revision | jq -r .sha)..origin/main"
   ```

3. run が緑なら反映されている。出せないときは赤くなり、`plan` に理由が出る (検査を通っていない・反映済みより古い など)

反映済みより古い SHA は指定しても出せない (D1 のスキーマは前にしか進まない)。前のコードへ戻すのは
`npx wrangler rollback` で、戻した後は先に凍結する。そうしないと、次の反映で戻したコードがまた出る。

### 反映が途中で落ちたとき

順は preview → stats (専用の D1 と Worker) → 本体の D1 → web。前の段が落ちたら後の段は出ない (ADR 0105)。`deploy` の
ジョブでどのステップが落ちたかを見る。web まで通らなかった SHA は「反映済み」に数えないので、版のタグも付かない。

| 落ちたステップ | 本番に残っている状態 | 利用者への影響 |
|---|---|---|
| preview | すべて前のまま | 無し |
| stats | preview だけ新しい | 本体と実行環境は、どちらが先に新しくなっても動くように作ってある |
| web (D1 の適用) | preview と stats が新しい。D1 は、失敗したマイグレーションの手前まで当たっている | 前の本体が新しいスキーマで動く。列や表を消すマイグレーションなら壊れうる (2 段に分けて防ぐ — ADR 0158) |
| web (デプロイ) | preview・stats・D1 が新しく、本体だけ前のまま | 同上 |

1. 本体が動いているかを `https://p5stage.org/api/health` と、ログイン・保存・作品ページで確かめる。壊れていれば
   障害として扱い、3 は緊急反映で行う
2. 原因を分ける。Cloudflare 側の一時的な失敗や権限 (7403) なら、直ったところで同じ SHA を出し直せばよい。適用済みの
   マイグレーションは読み飛ばされ、続きから当たる。コードやマイグレーションの誤りなら、直す PR をマージする。
   **落ちた SHA より古い SHA は出さない** (D1 が先に進んでいる)
3. 出し直す。マージのたびの反映なら、main の最新の run の `deploy` を人が再実行する。日次の反映枠なら、次の枠が
   同じ SHA か、それより新しい SHA を自動で出し直す。待てなければ緊急反映で起こす
4. 反映した SHA が `https://p5stage.org/api/revision` に出ることを確かめる

### 利用停止を伴う計画作業

反映ではサービスは止まらないので、告知は要らない。データの移し替えなど、止める作業だけが対象。

1. **原則 7 日前までに告知する。** 日時・止まる範囲・終わる目安を、サイト内の知らせと稼働状況ページの両方に出す
   - サイト内の知らせを出す仕組みはまだ無い。できるまでは、稼働状況ページ (フッターから辿れる) にだけ出す
   - 稼働状況ページは、`shinyaoguri/p5stage-status` に `maintenance` ラベルの Issue を立てると「計画メンテナンス」に
     載る ([Upptime の手順](https://upptime.js.org/docs/scheduled-maintenance))。ラベルは初回に作る。本文の先頭に次を書く
     (時刻は UTC からの差を付け、`expectedDown` には `.upptimerc.yml` の監視先の slug を並べる)

     ```html
     <!--
     start: 2027-02-01T05:00:00+09:00
     end: 2027-02-01T06:00:00+09:00
     expectedDown: <止まる監視先の slug>
     -->
     ```

2. 作業の前に凍結を始め、ほかの反映と重ねない
3. **終わったら、稼働状況ページの同じ Issue にコメントで報告する** (終わった時刻・残っている影響)。予定より延びるときも
   同じ場所に書く。Issue は `end` の時刻に Upptime が閉じる

## 研究用の統計の受け口 (#824 / ADR 0126)

`apps/stats` の Worker `p5stage-stats` が `https://stats.p5stage.org/v1/events` で受ける。
本体とは別の Worker で、研究用の D1 `p5stage-stats` に触れるのはこの Worker だけ。

- **数えるのは `STATS_ACCEPTING` が `"true"` のときだけ** (`apps/stats/wrangler.jsonc` の vars)。
  本番は `"false"` で出してあり、受け口は検証だけして 204 を返す。所属機関の倫理審査で
  オプトアウト方式を確かめてから、人が出す PR で `"true"` にする (ADR 0126 決定 8)。止めるときも
  同じ値を `"false"` に戻す PR を出す。作品ページからの送信は、別に、プライバシーポリシーの版が
  `null` の間は始まらない
- 呼び出しのログ (`observability`)・ログの転送 (`logpush`)・tail は使わない。Worker の中でも本文と
  ヘッダーを記録しない。ダッシュボードで Workers Logs を有効にしない (有効にしても次のデプロイで
  設定ファイルの値に戻る)
- 加算は月ごとの Durable Object `StatsTally` の SQLite で行い、最後の加算から 10 分以内に累計を
  D1 の `stats_counts` へ上書きする (小さい累計では上書きしない)。D1 のマイグレーションは
  `apps/stats/migrations/` で、deploy のときに `npm run deploy` (apps/stats) が当てる
- D1 は `npx wrangler d1 create p5stage-stats` で作った (2026-12-13)。ID は `wrangler.jsonc` にある
- 連打は rate limiting binding `STATS_RATE_LIMITER` (`namespace_id` 824001、接続元ごとに 60 秒 60 回)
  で 429 にする。鍵の接続元は保存しない
- 送る側は一般公開の作品ページだけ (環境計測は #825、制作過程の計測は #826)。本体の `PUBLIC_STATS_ORIGIN` (`apps/web/wrangler.jsonc`) が
  受け口のオリジンで、送り先を持つ作品ページの CSP の `connect-src` にだけ足す。端末内の停止の印
  (localStorage の `p5stage:stats-opt-out`)・Global Privacy Control / DNT・保存できない環境では送らない。
  本体の側で止めるときは `PUBLIC_STATS_ORIGIN` を空にする PR を出す (CSP からも外れる)

### 確定・読み出し・保持・削除 (#829 / ADR 0126 決定 7)

決まりの本体は `apps/stats/src/report.ts`。計測の定義の版と、停止・欠測の期間は
[stats-records.md](stats-records.md) に件数とは別に記録する。

- **確定**: 月 (JST) が明けて 2 日たった月を確定とする。受け口は受けた時刻で月を決めるので、
  月が明けた後に前の月が増えるのは、届きかけの送信と書き出しの再実行だけ
- **読み出し (CSV)**: 確定した月だけを `npm run stats:export -- --month 2027-01 > stats-2027-01.csv`
  で出す。確定前の月は断る。少数の区分は統合し、総数との差から逆算できる区分も残さない
  (10 件未満の区分を `merged` にまとめ、まとめても 10 件に届かない軸は出さない。`--min` で閾値を
  上げられるが下げられない)。出すのは件数で人数ではない
- **読み出しの権限**: 研究用の D1 に触れる binding は受け口の Worker だけが持ち、本体の Worker は
  持たない。手元からの読み出しには Cloudflare の資格情報が要る。書き出しには、`wrangler login` ではなく、
  権限を D1 だけに絞った API トークンを `CLOUDFLARE_API_TOKEN` に入れて使う (D1 の権限はアカウント
  単位で、本体の D1 も読めてしまうので、トークンは研究の担当者だけが持ち、用が済んだら失効させる)。`wrangler d1 execute` で表を直に読むのは障害の調査に限り、確定前の値や
  統合前の値を研究・公表に使わない
- **集計元の片付け**: 月ごとの Durable Object (`StatsTally`) は、月が明けて 1 日たったところで最後の
  書き出しをしてから自分の累計を消す (アラームで自動。確定より前に済む)。書き出しが失敗したときは
  消さずにアラームが再実行される
- **保持**: D1 の行は確定から 24 か月 (仮案) で消す。受け口の Worker の Cron (毎日 03:17 JST、
  `wrangler.jsonc` の `triggers`) が `DELETE FROM stats_counts WHERE month_jst < <境の月>` を流す。
  1 回失敗しても翌日に消える。止まっていないかは、ダッシュボードの Worker `p5stage-stats` の
  Cron の実行履歴で見る (呼び出しのログは残していないので、成否だけが分かる)
- **消えるまで**: 消した行は D1 の Time Travel で 30 日は復元できるので、完全に消えるのは削除から
  30 日後。D1 の手作業のバックアップ (`wrangler d1 export`) は取らない
- **複製 (書き出した CSV)**: 置き場所は研究の担当者が決めて記録し、元の月と同じ期限 (確定から
  24 か月) で消す。公表した集計 (論文・発表に載せた表) は複製に数えない
- **保持の期間を変える**: `apps/stats/src/report.ts` の `RETENTION_MONTHS` と、この節と
  プライバシーポリシーの記載をそろえて変える

## 運営用の Web Analytics (#828 / ADR 0126 決定 1・2・8)

Cloudflare Web Analytics のビーコンを、本番の `/` と `/explore` の通常表示にだけ手で読み込む
(`apps/web/src/lib/analytics/web-analytics.ts`)。研究用の統計とは別系統で、突合しない。停止の
仕組みは持たず、プライバシーポリシーで公表する。

- **読み込む条件**: サイトのトークン `PUBLIC_CF_WEB_ANALYTICS_TOKEN` (`apps/web/wrangler.jsonc` の
  vars) が入っていて、プライバシーポリシーの版 (`apps/web/src/lib/legal/versions.ts` の
  `PRIVACY_VERSION`) が `null` でないとき。そのうえで、クエリ・フラグメントが付いた表示と、参照元に
  許可外のパスや値がある表示 (招待・限定公開・作品の個別 URL・検索から移った直後、本体の下の
  ホストからの移動、パスまで送ってくる外のサイト) では読み込まない。ビーコンの配信元
  (`https://static.cloudflareinsights.com`) と送信先 (`https://cloudflareinsights.com`) は、読み込む
  ページの CSP にだけ足す
- **トークンを入れる (運営者)**: Cloudflare のダッシュボードの Web Analytics で、サイト `p5stage.org`
  を **JS スニペットで手で入れる形** で追加し、表示された `token` の値を控える。
  **自動挿入 (automatic setup / Cloudflare のプロキシが全ページに差し込む設定) は有効にしない** —
  全ページに載り、CSP の nonce を付けて差し込まれるので、ここで絞った条件が効かなくなる。
  ゾーンの設定で RUM (Web Analytics の自動挿入) がオフになっていることも確かめる。
  控えたトークンは公開値なので、`PUBLIC_CF_WEB_ANALYTICS_TOKEN` に入れる PR を人が出す。
  プライバシーポリシーの版が `null` の間は、入れても何も読み込まない
- **止める**: `PUBLIC_CF_WEB_ANALYTICS_TOKEN` を空に戻す PR を出す (CSP からも外れる)
- **数の読み方**: 数えるのは表示の回数で人数ではない。地域の除外・広告ブロッカー・クエリ付きや
  許可外の参照元で読み込まなかった表示・Cloudflare 側のサンプリングで欠ける。研究に使わない
- 手元 (`.dev.vars`) では空にして読み込まない。E2E はダミーのトークンを入れ、ビーコンの配信元と
  送信先をテストの中で差し替える (`e2e/web-analytics.spec.ts`)。ほかのテストからも外へ出ない
  よう、E2E のブラウザはこの 2 つのホストの名前を引けない (`playwright.config.ts`)

## 環境ごとの Gist の確認

ADR 1148。昇格の対象はコードだけ。Beta は本番と同じ作品を扱うので、持ち出しは要らない (ADR 1214)。
Dev から持ち出すときは、未同期の編集も含め各ファイルの
コードを手元にコピーし、利用する権利のある素材の原本と出典を保管する。移動先で改めてログインし、
新規作品にコードを貼り付け、素材を登録し直してから保存する。元作品と既存の本番作品は変更しない。
Gist ID、履歴、URL、提出先、権限、セッション、同期の控えは引き継がない。

### 日常の試験

`npm test -- gist-boundary gist-sync older-revisions studios-gist-clone-store` で合成データを使う。
認可・保存・再ログインの通しは `npm run test:e2e -- e2e/auth.spec.ts e2e/flow.spec.ts e2e/gist-push.spec.ts --project=chromium` で偽 GitHub に接続する。

### 実 GitHub を使う任意の試験

1. 他の Gist がない専用アカウントと専用のブラウザプロファイルを使う。新しい作業コピーで
   [開発ガイド](development.md) の初期設定を行う。空のローカル D1・R2 とローカル専用 OAuth App を使い、
   `GITHUB_TEST_ORIGIN` は設定しない。サンプルや他環境のデータを入れない。専用の資格情報は
   gitignore 済みの `apps/web/.dev.vars` だけに置く。
2. `npm run dev` と `npm run dev:preview` を起動し、localhost で認可前の表示とログイン先を確認する。
   ダミーのコードを新規保存・改名・再保存し、派生も作る。GitHub で作者、secret、別々の ID と
   履歴を照合する。作品削除で Gist が残ることを確認し、ログアウトして専用アプリの認可を解除する。
   記録は成功・失敗と対象コミットに限り、トークンや作品 URL を載せない。
3. 本番固有の確認は #1147 の昇格手順で扱う。本番用の設定と既存作品は非本番へ持ち込まない。
   本番版のビルドで接続先と資格情報の変数名、旧形式の合成行で読み書きの互換性を検証する。
   実際の OAuth 復帰先、稼働中の Worker の接続、既存作品の再保存はローカルでは証明できない。
   運営者の承認を得た試験だけを専用作品で行い、不一致なら昇格を止める。

## Gist へ後から送る保存 (#1014 / ADR 0153)

保存を「版を控え (D1) に積み、作者ごとの Durable Object が後から Gist へまとめて push する」経路で受ける
利用者を、Worker の変数で選ぶ。**本番と Beta では全員 (`*`)。** 初回の保存だけが、今までどおりその場で Gist を作る。

| 変数 | 値 | 効き目 |
|---|---|---|
| `GIST_PUSH_USER_IDS` | カンマ区切りの GitHub の数値 ID。`*` だけなら全員。既定は空 | 載っている利用者の、2 回目以降の保存 (Gist がある作品) を push の経路で受ける |
| `GIST_SYNC_INTERVAL_SECONDS` | 秒。**本番では設定しない** (既定 60 秒) | 同じ作者の Gist へ送る間隔。E2E が待ちを縮めるためだけにある |

- **一度 push で同期を始めた Gist は、変数から外しても push のまま。** PATCH に戻すと Gist の先端が動き、
  送り手が「外で進んだ」として止まる。戻す手順は無い (段 4 で全員を push に切り替える前提)
- **同期が遅れても、止まっていても、作品ページは進む** (#1173)。編集を終えた時点で保存済みの最新版が出るので、
  作品ページの版が Gist に無いことがある。届いたかは `gist-sync` のログと、作者のエディタの保存のボタンの説明で見る
- 中身を読めないファイル (1MB 超・画像などテキストでないもの) は、中身を送らずに Gist に残す (#1020 /
  ADR 1187)。Gist にある blob の SHA が分からないときだけ、変数に載っていても同期を始めず PATCH のまま
- 全員にしたのは、下の「Dev で確かめる」を通した後、まだほかに利用者がいないうち (#1270)
- **Beta を先に、まとめて置いた版 (`.pack`、ADR 0913) を読める版へ進める。** 本番の値は merge で効くが、Beta の版は
  `Deploy Beta` を起動するまで変わらない。古いままだと、本番で続けて実行した版が Beta で開けない
- 値は `apps/web/wrangler.jsonc` と `apps/web/wrangler.beta.jsonc` の `vars` に、同じ PR で同じ値を書く。Beta は本番と
  同じ作品を保存するため。食い違うと環境の設定の検査 (`scripts/environments.ts`) が落ちる

### Dev で確かめる (#909)

Dev では開発者 (`DEVELOPER_GITHUB_IDS`) の全員が push の経路で保存する。Dev は専用の OAuth App (`gist` の権限だけ) と
実際の GitHub を使うので、本番の既定を変える前に、実物で送れることと、Worker の CPU とメモリに収まることを見る。

1. `https://dev.p5stage.org` で新しい作品を保存する (初回は PATCH と同じく、その場で Gist ができる)
2. 中身を変えて実行するのを、間をあけずに 10 回くり返す (続けて実行した版も残る — ADR 1228)。1〜2 分待ち、作品の Gist の Revisions に 10 版が
   実行した順に並ぶことを見る。続いた分は 30 秒ごとに 1 組で送る (ADR 0913) ので、ブラウザの開発者ツールのネットワークに
   `runs` への要求が 1 回か 2 回だけ出る
3. 中身を変えて保存を押す。待たずに Gist に届くことを見る
4. GitHub の Gist の画面で別のファイルを足し、エディタで実行する。足したファイルが残ったまま続きが届くことを見る
5. Cloudflare の Workers Logs (p5stage-web-dev) で `gist-sync` を引く。`"kind":"synced"` が並び、`stopped` と `retry` が
   無いことと、その起動の CPU 時間を見て、#909 に残す

### 同期のログの読み方 (#1183 / #1219)

作者ごとの送り手は、1 回起きるたびに `gist-sync {…}` を 1 行残す。Gist が p5stage の外で編集されたときの行:

| 行 | 意味 | すること |
|---|---|---|
| `"kind":"rebased"` | 外部編集と競合しなかったので、未同期の `revisions` 版を外部編集の上へ付け直した。次の回で送る | 無い。同じ Gist で続くなら、送る直前に毎回編集されている |
| `"kind":"stopped","reason":"diverged"` | 自動では統合できず、同期を止めた。Gist も控えも書き換えていない。理由は `detail` | 無い。作者のエディタに「確かめて再開する」が出て、本人が `/edit/sync` で残すほうを選ぶ |

`diverged` の `detail` は次の 5 つ。

| `detail` | 自動で統合しなかった理由 | 作者が画面でできること |
|---|---|---|
| `conflict` | 同じファイルを両側が違う内容に変えた (途中の 1 版だけの競合も含む) | 両側で変わったファイルごとに選ぶ |
| `no_base` | 共通の編集元が Gist の履歴に無い (履歴の書き換え・1,000 版より前) | 中身の違うファイルを全部選ぶ |
| `unreadable` | 中身を正しく読めないファイル (1MB 超・テキストでない) が変わった、またはファイルが 300 を超えた | 読めないファイルは GitHub のまま残し、ほかを選ぶ。300 超は GitHub で減らしてから開き直す |
| `too_many` | 未同期が 100 版を超えた | 1,000 版までは選んで再開できる。超えたら同じ画面から、届いていない版を ZIP で取り出す |
| `invalid` | 統合した一式が作品として成り立たない (`index.html` が無い・作者が持たない素材を参照する など) | 片側だけの変更も選び直す |

作者が再開すると `gist-sync-resolved {…}` が 1 行残る。`revisions` は付け直した版の数、`added` は選んだ結果の版を
足したか、`resumed` は控えのまま再開したときの止めた理由。この行の後に `synced` が続けば届いている。`stopped` が続けば、
再開した後にまた止まった。どの行にもファイル名と中身は書かない。

## 日次 Cron (前提のプランと見張り — #710 / ADR 0047・0136)

本体の Worker は毎日 04:17 UTC (13:17 JST) に 1 回起動し、記録・集計・ライブと編集の後始末・
消し残しの回収・埋め戻しを順に走らせる (ジョブと順序の正本は `apps/web/src/worker.ts` の
`scheduled` と `lib/cron/daily.ts`)。どのジョブも 1 起動の上限まで進めて続きの位置を D1 に残し、
翌日の起動が続きから再開する。

### 前提のプラン: Workers Paid

**本番は Workers Paid** (ADR 0136)。日次 Cron は 1 起動で D1 を定常約 623 クエリ・サブリクエストを
約 2,300 使い、Paid の上限 (1 起動 D1 1,000・サブリクエスト 10,000) を要する。Free (どちらも 50) に
下げると最初の数ジョブで上限に当たり、回収が進まずに R2 と D1 に溜まり続ける。

- 1 起動の予算の正本は ADR 0047 の表 (と追記)。ここには写さない
- **ジョブを足す・上限を変えるときは**、ADR 0047 に追記で行を足し、定常の合計が D1 1,000 に収まるかを
  確かめる。結果をここで見張れるよう、ジョブは 1 起動ごとに `<ジョブ名> {…}` の 1 行を `console.log` で残す

### 追いつかない状態の見分け方

ダッシュボードの Workers Logs (Workers & Pages → p5stage-web → Logs。`observability` は有効) で、
Cron の起動のログをジョブ名で引く。**1 日だけなら気にしなくてよい** (続きは翌日に回る)。
次のどれかが**何日も続く**なら、流入が 1 起動の上限を上回って滞留している。

| ログの行 | 滞留の兆し |
|---|---|
| `定期実行のジョブが失敗しました: <名前>` (error) | 同じジョブが毎日落ちている。そのジョブの続きが進んでいない |
| `revision-retention {…}` | `stoppedBy` が `queries` か `time` (1 周を終えると `lap`) |
| `thumbnail-retirements {…}` | `stopped` が `budget` か `time` (尽きると `drained`) |
| `asset-gc {…}` | `collected` が上限の 200 に張り付く |
| `orphan-gist-gc {…}` | `collected` が上限の 20 に張り付く。`failed` が続く |
| `deleted-sketches {…}` | `limited` が `true` (上限の 20 まで引いた)。`failed` が続く |
| `live-frames {…}` | `limited` が `true` (上限の 1 万件まで見た)。`deleted` が毎日多いなら、作業中だけの画像を Durable Object が消し損ねている |
| `gist-sync-stalled {…}` | `woken` が毎日 0 より大きい (作者の Durable Object の alarm が失われている)。`failed` が続く、`limited` が `true` (上限の 100 人まで起こした)。`long.revisions` が増え続ける (30 日を超えて届いていない版。`authors` は作者の数、`oldest` はいちばん古い版の時刻)。**消えることは無く、手で消さない** (ADR 0153 の #1226 の追記)。戻らない作者の分は増えないので、増え続けるなら止まったままの作品で保存が続いている |
| `thumbnail-gc {…}` | `wrapped: true` (1 周した) が長く出ない。1 周にかかる日数が伸びていく |
| `view-fold {…}` | `days` が毎日 7 日分 (さかのぼりの上限)、または `failedDay` が出る |

量を直接見るなら、本番の D1 を読むだけのクエリで数える (`--remote` は本番。書き込む文は打たない)。

```bash
# 削除した作品の消し残し (deleted-sketches)
npx wrangler d1 execute p5stage --remote --cwd apps/web --command "SELECT COUNT(*) FROM sketches WHERE deleted_at IS NOT NULL AND content_purged_at IS NULL"
```

```bash
# 期限を過ぎたのに残っている差し替えのサムネイル (thumbnail-retirements)
npx wrangler d1 execute p5stage --remote --cwd apps/web --command "SELECT COUNT(*) FROM thumbnail_retirements WHERE due_at <= unixepoch() * 1000"
```

```bash
# 回収待ちの blob と Gist。いちばん古い印が猶予 (既定 7 日) よりずっと前なら追いついていない
npx wrangler d1 execute p5stage --remote --cwd apps/web --command "SELECT 'blobs', COUNT(*), datetime(MIN(orphaned_at) / 1000, 'unixepoch') FROM blobs WHERE orphaned_at IS NOT NULL UNION ALL SELECT 'gists', COUNT(*), datetime(MIN(orphaned_at) / 1000, 'unixepoch') FROM orphan_gists"
```

```bash
# 各ジョブの続きの位置と、最後に進んだ時刻
npx wrangler d1 execute p5stage --remote --cwd apps/web --command "SELECT key, value, datetime(updated_at / 1000, 'unixepoch') FROM gc_state ORDER BY key"
```

滞留が続くときは、そのジョブの上限を ADR 0047 の予算の内で引き上げるか、ADR 0133 (古い版の片付け) と
同じく 1 起動の仕事を件数でなく予算で切る形に改める。

## D1 の容量 (#798 / ADR 0157)

本体の D1 (`p5stage`) は **1 データベース 10 GB が上限**で、Workers Paid でも料金を払っても引き上げられない。
**5 GB を再評価の目安**にして、そこで台帳のキー短縮か DB の分割を決める (ADR 0157 決定 4)。分割には
数か月の準備が要るので、5 GB に届くのを待たずに、今の大きさと月の増え方から残り期間を追う。

### 残り期間を追う (月に 1 回)

本番の D1 を読むだけのコマンド (書き込む文は打たない)。

```bash
# データベースの大きさ (database_size)
npx wrangler d1 info p5stage --cwd apps/web --json
```

```bash
# 大きくなりうる表の行数。COUNT(*) は表を全部読むので、月 1 回にとどめる
npx wrangler d1 execute p5stage --remote --cwd apps/web --command "SELECT 'sketches', COUNT(*) FROM sketches UNION ALL SELECT 'gist_revisions', COUNT(*) FROM gist_revisions UNION ALL SELECT 'blob_refs', COUNT(*) FROM blob_refs UNION ALL SELECT 'gist_blobs', COUNT(*) FROM gist_blobs UNION ALL SELECT 'gist_save_months', COUNT(*) FROM gist_save_months UNION ALL SELECT 'sketch_daily_views', COUNT(*) FROM sketch_daily_views"
```

1. 日付・`database_size`・表の行数を、前の月の値と並べて Issue のコメントに積む (D1 は今の値しか
   返さないので、記録しないと増え方が出ない。置き場は ADR 0157 の「影響」)。ダッシュボードの D1 の画面 (p5stage) に出る大きさでもよい
2. 月の増分 Δ = 今月の大きさ − 先月の大きさ。**5 GB までの残り = (5 GB − 今の大きさ) / Δ か月**、
   上限までの残り = (10 GB − 今の大きさ) / Δ か月
3. 表ごとの内訳は、行数に `npm run measure:d1` の「現行の内訳」の B / 行 (索引込み) を掛けて見積もる。
   行 ID なしに組み直した後 (マイグレーション 0068 — #1027) の手元の計測で、`gist_revisions` は 1 行 約 250〜310 B、
   `blob_refs` は約 350〜440 B (組み直す前は約 340〜380 B と約 430〜490 B)。
   合計が `database_size` と大きくずれるなら、台帳の外の表 (閲覧の日次・検索の索引など) が効いている
4. 次のどれかに当たったら、ADR 0157 決定 4 の再評価を始める
   - 大きさが **5 GB** を超えた
   - **上限までの残りが 6 か月**を切った (増え方が速いと、5 GB より前に準備の期間が足りなくなる)

**消した行の跡 (空きページ) がこの大きさから外れるかは確かめていない。** SQLite は消した行のページを
ファイルに残して次の書き込みで使い直すので、古い版の片付け (ADR 0109) が回っていれば増え方は鈍るが、
大きさがすぐに減るとは限らない。

### 分割するときの論点

再評価で分割を選んだときに決めることを、今のスキーマから整理しておく (決めるのは再評価のとき)。

- **準備期間**: 2〜3 か月を見込む。D1 の binding とマイグレーションの置き場をもう 1 つ持ち、CI の
  `migrations apply` とデプロイの順 (ADR 0105) を 2 つの DB に広げ、台帳に触る経路を書き換え、既存の行を
  日次 Cron で予算を切ってコピーし (ADR 0047)、両方を読む期間を置いてから元の行を消す。消すまでは元の DB の
  大きさは減らないので、上限までの残りがこの期間より長いうちに始める
- **分割単位は、まず機能で分ける**: 版・素材参照の台帳 (`gist_revisions`・`blob_refs`・`gist_blobs`・
  `gist_save_months`) を別の DB に移す。台帳は `gist_id` で閉じていて、版の数に比例して増えるのはここ
  だけ。作者や作品の ID で行を散らす (シャーディング) と、一覧・検索・スタジオのどの問い合わせも全部の DB
  を回ることになるので、機能で分けても足りないときの次の手にする。時期で分ける (古い版を別 DB) は、
  片付けが既に作品あたりの版の数を抑えているので効かない
- **横断検索**: 作品の検索 (`sketch_search`、FTS5) と一覧は `sketches` と同じ DB に残せば今のまま動く。
  作品を散らす場合は、全体の索引を 1 つの DB に集めるか、外の検索に出す必要がある
- **参照整合性**: 台帳はもともと外部キーを張っていない (ADR 0015・0016・0109) ので、壊れるのは外部キーでは
  なく**1 つの batch (トランザクション) で決めていた判断**。D1 の batch は DB をまたげない
  - 古い版の片付けは、止めた版 (`sketches`・`studio_entries`・`gist_outbox`) と台帳を 1 つの問い合わせで
    突き合わせている (ADR 0133)。分けると、止めた版を読んでから消すまでの間に提出された版を消しうるので、
    消す直前に読み直すか、提出の側が台帳に印を書く形にする
  - 孤児の素材の回収 (`ORPHAN_CONDITION`) は所有 (`user_blobs`) と参照 (`blob_refs`・`gist_blobs`) を 1 つの
    条件で見ている。所有と参照を同じ DB に置くか、印を付けてから猶予の後に読み直す今の手順 (ADR 0015) を
    両方の DB に当てる
  - 作品の削除と孤児の Gist の回収 (ADR 0027) は、元の DB の印を起点に台帳の DB を後から消す、何度
    流しても同じになる掃除にする
  - 保存は「R2 → 台帳 → 配信の版 (`sketches.current_revision`)」の順で書いている (ADR 0145) ので、
    DB が分かれても順を守れば、台帳に無い版を配ることは起きない

## リリース (版のタグ)

版はタグ (`v0.x.y`) と GitHub Release だけで表し、リポジトリのファイルは変えない (ADR 0049)。
出すのは `.github/workflows/release.yml` で、人がタグを打つことはない。

- **日次で出る。** 本体 (`web (本体) をデプロイ`) を最後に実際に出した `deploy` の SHA (= 本番に
  出ている SHA) に打つ。main の先端ではない。マージのたびの反映も、日次の反映枠と緊急反映も見て、
  反映した SHA は `deploy` のジョブの名前から読む (#832)。資格情報が無い・直前に見送ったなどで
  デプロイを飛ばした run は、ジョブが成功でも数えない (#667)
- **上げ幅は squash の題で決まる。** 前の版から 0.x の間は `feat` と `!` で minor、`fix` と
  `perf` で patch。どれも無い日は出ない。ノートも同じ題から組む (`scripts/release.mjs`)
- **急ぐときは PR に `release:now` ラベルを付けて merge する。** その PR が本番へ反映されたところで、
  日次を待たずに出る。早まるのは版だけで、反映は早まらない (日次の反映枠なら、次の枠で反映された直後に出る)
- **Cloudflare の version との辿り方。** `deploy` は `wrangler deploy --message <SHA>` で出すので、
  タグ → SHA → Worker の version と辿れる (`npx wrangler deployments list --cwd apps/web` の
  message 欄)。巻き戻すときは、この SHA から `wrangler rollback` の対象の version を選ぶ。
  **#940 (`e75e37f`) より前へは戻さない** — 続く版で共用した素材の参照を読めず、使用中の素材を
  消しうる (ADR 0145 の「移行の順」)

## Worker の secret

`wrangler.jsonc` に書けない値は、本体の Worker (`p5stage-web`) の secret として入れる。
一度入れればデプロイをまたいで残る。

| 名前 | 用途 | 無いとき |
|---|---|---|
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App の Client Secret (ADR 0009) | ログインできない |
| `ANALYTICS_ACCOUNT_ID` | 閲覧数の集計が叩く Analytics Engine の SQL API のアカウント ID (ADR 0033) | 閲覧数が増えない (下記) |
| `ANALYTICS_API_TOKEN` | 同じく API トークン。権限は **Account / Account Analytics / Read** だけ | 同上 |

### secret を入れる・替える

本体の Worker に入れる (値は聞かれてから貼る。コマンドの引数に書かない)。

```bash
npx wrangler secret put <名前> --cwd apps/web
```

secret の変更は**最新の版を基に**新しい版を作ってデプロイする。PR の CI は web の版を
上げない (`wrangler deploy --dry-run` だけ — #347) ので、最新の版はいつも main の `deploy` が
出した本番の版で、そのまま通る。入れた後、最新のデプロイが secret の変更の版で 100% に
なっていることを確かめる。

```bash
npx wrangler deployments list --cwd apps/web
```

#### 「latest version … isn't currently deployed」で拒まれたら

```
✘ [ERROR] Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed.
```

最新の版が本番の版と食い違っている (誰かが手で `wrangler versions upload` した、#347 より前に
PR の CI が上げた版が残っている、`wrangler rollback` で前の版へ戻した、など)。そのまま通すと
本番に出ていないコードが出てしまうので、wrangler (API) が拒んでいる。**最新の版を本番の版に
そろえてから**入れ直す。

**`wrangler rollback` の後は下の手順を使わない。** main の `deploy` を再実行すると、戻したばかりの
コードがまた本番に出る。戻した原因を直したコードを main に出し (その `deploy` で最新の版 = 本番の版に
なる)、それから `secret put` する。

**`DEPLOY_MODE` が `scheduled` のときと凍結中は、1〜2 の代わりに緊急反映で、いま本番に出ている SHA
(`https://p5stage.org/api/revision`) を指定して出し直す** (CI は `deploy` を走らせない。同じ SHA なのでコードは変わらない)。

1. main の最新の push の CI を確かめる。**最新でない run を再実行すると古いコードへ戻る**ので、
   必ず最新の 1 本を使う (実行中なら終わるのを待つ。終われば 3 へ進んでよい)

   ```bash
   gh run list --workflow ci.yml --branch main --event push --limit 1
   ```

2. その run の `deploy` ジョブを再実行する (Actions の画面で deploy を Re-run しても同じ)。
   `wrangler deploy` が main のコードで版を作って 100% 出すので、最新の版 = 本番の版になる。
   D1 のマイグレーションは適用済みが読み飛ばされ、preview・web は同じコードを出し直すだけ

   ```bash
   gh run view <run の ID> --json jobs -q '.jobs[] | select(.name | startswith("deploy")) | .databaseId'
   gh run rerun <run の ID> --job <上で出た job の ID>
   ```

3. 終わったらすぐ上の `wrangler secret put` を打ち直し、`wrangler deployments list` で確かめる
4. また同じエラーで拒まれたら、2 と 3 の間に誰かが版を上げた。2 からやり直す。
   拒まれている間は何も変わっていない (失敗の仕方が安全側に倒れている)

使わないもの:

- **`wrangler versions secret put`** (エラーが勧める 1 つ目): 最新の版を基に版を作る。最新の版が
  本番と食い違っているときは、その食い違った版を基に作ってしまう
- **ダッシュボード** (Settings → Variables and Secrets): どの版を基に新しい版を作るかが
  公式のドキュメントに書かれておらず、確かめられない

表のどの secret (`GITHUB_CLIENT_SECRET` を含む) も、足すときも替えるときもこの手順で入れる。

### 閲覧数の集計の secret

閲覧数 (ADR 0033) は、作品ページの閲覧イベントを Workers Analytics Engine に書き、日次の Cron が
SQL API で数えて D1 へ集約する。書く側はバインディング (`wrangler.jsonc` の
`analytics_engine_datasets`) だけで動き、データセットは最初の書き込みで作られる。
**数える側だけに下の 2 つの secret が要る。**

1. Cloudflare のダッシュボードで API トークンを作る (My Profile → API Tokens → Create Token →
   Create Custom Token)。権限は **Account / Account Analytics / Read** の 1 つだけ、
   Account Resources は p5stage のアカウントに絞る。デプロイ用の `CLOUDFLARE_API_TOKEN` とは
   別のトークンにする (Worker に置くので、読むだけの権限に留める)
2. 上の「secret を入れる・替える」の手順で、2 つの secret を入れる (1・2 で最新の版を
   本番の版にそろえてから、続けて打つ)

   ```bash
   npx wrangler secret put ANALYTICS_ACCOUNT_ID --cwd apps/web
   npx wrangler secret put ANALYTICS_API_TOKEN --cwd apps/web
   ```

3. 次の Cron (毎日 04:17 UTC = 13:17 JST) の後、ログ (Workers Logs) に
   `view-fold {"skipped":false,"days":[…]}` が出ていれば集約できている。`view-fold skipped` は
   secret が読めていない、`view-fold: SQL API が 403 を返しました` はトークンの権限か
   アカウント ID が違う

閲覧の無い日には、SQL API が空の結果ではなく 422 (`unable to find type of column`) を返すことがある。集計は点の数を
数え直し、0 なら閲覧の無い日として次の日へ進む (#955)。この 422 がログに出て `failedDay` が続くときは、
点があるのに数えられていない。続けて出る `点の数を確かめられませんでした` の行に、数え直しの結果がある。

secret を入れる前でも、デプロイも閲覧も Cron のほかのジョブも止まらない。その間の閲覧イベントは
Analytics Engine に溜まり (保持は 3 か月)、入れた後の Cron が 1 回に 7 日分ずつさかのぼって集約する。
作者に見える閲覧数が 0 のままになるだけ。

## いいねの頻度の上限 (rate limiting binding)

いいねを付ける・外す API は、利用者ごとに **60 秒に 20 回**までに抑える (ADR 0033 の
決定 1 の補足)。数えるのは `wrangler.jsonc` の `ratelimits` (`LIKE_RATE_LIMITER`) で、
secret もダッシュボードでの作業も要らない (この binding はダッシュボードに表示されない)。

- 値を変えるときは `wrangler.jsonc` の `simple` を直してデプロイする。期間 (`period`) は
  10 か 60 秒しか選べず、`Retry-After` の秒数 (`lib/sketches/like-rate-limit.ts`) と
  揃える。上限 (`limit`) は E2E (`e2e/like-rate-limit.spec.ts`) にも同じ値がある
- `namespace_id` はアカウント内で一意の整数。同じ値の binding は Worker をまたいで数を
  共有するので、別の用途の制限を足すときは別の値にする
- 数は Cloudflare の拠点ごとのおおよその値で、厳密な上限ではない。断った数はログに
  出していない (429 の数は Workers の Observability で応答の状態から見る)

## 通報の確認 (#451 / #529 / #535 / ADR 0085・0120)

管理者は `/admin/reports` で、片付いていない通報のある作品・スタジオ・感想を見る (認可は `/admin` と同じ
`ADMIN_GITHUB_IDS`。ヘッダーからのリンクは無い)。種類の列で作品・スタジオ・感想を見分ける。

- 「一覧から外す」は作品を消さずに一覧・検索・ライブの棚から外す。「問題なしとして戻す」は
  外していない状態に戻す。どちらもその作品の未処理の通報を片付ける
- 別々の 3 人の通報がたまった作品は、運営が決めるまで仮に外れている (「仮に外している
  (判断待ち)」)。誤って外れても作品は消えず、URL からは開ける
- 外した作品は同じページの下に並び、「一覧に戻す」で戻せる。作者には作品の情報で
  「運営の確認のため、一覧から外しています」とだけ出る (理由・数・通報者は出ない)
- スタジオの「制限する」は、スタジオを消さずに一覧から外し、スタジオとコレクションの説明文を
  誰にも見せず、新しい参加 (招待 URL と「参加する」) を止める。作品と所属は残る。所属者と主催には
  「運営により制限中」の帯だけが出る (理由・数・通報者は出ない)。主催は設定で説明文の原文を
  見て直せる。制限したスタジオは同じページの下に並び、「制限を解く」で戻せる
- スタジオに別々の 3 人の通報がたまったときの仮の外し (「仮に外している (判断待ち)」) は、
  一覧から外すだけで、説明文も参加も止めない (授業のスタジオで少数の所属者が通報を重ねても、
  主催の案内が消えないように)
- 感想 (スタジオに出した行への所属者どうしの言葉 — ADR 0120) は、本文の全文が管理画面に出る
  (運営はスタジオの所属者ではないので、スタジオのページでは読めない)。「非表示にする」は書いた本人
  以外に感想を見せなくする。別々の 3 人の通報がたまった感想も、運営が決めるまで同じく隠れる
  (「仮に非表示 (判断待ち)」)。本人には「運営の確認のため、ほかの人には表示していません」とだけ
  出る。非表示にした感想は同じページの下に並び、「表示に戻す」で戻せる。主催と書いた本人が感想を
  消すと行ごと無くなり、その感想への未処理の通報も片付く
- 異議は利用規約第 7 条の窓口で受ける。画面からの異議の申し立てはまだ無い
- 片付けた通報は、片付けてから 90 日で日次の Cron が消す (ADR 0138)。ただし外したままの作品・制限中の
  スタジオ・非表示の感想の通報は、処分が続く間は残る。戻すか対象が消えた後の日次で、期限を過ぎた分が消える。
  処分を戻した後も異議に答える材料を残したいときは、戻す前に手元へ控える
- 通報の頻度の上限は `REPORT_RATE_LIMITER` (1 人あたり 60 秒に 10 回)。いいねの上限と
  同じ作りで、`namespace_id` を分けている (上の節の注意がそのまま当てはまる)。感想を書く頻度の
  上限は別の `FEEDBACK_RATE_LIMITER` (1 人あたり 60 秒に 10 件)、作業中だけの画像 (ADR 0144) を送る上限は
  `LIVE_FRAME_RATE_LIMITER` (1 人あたり 60 秒に 20 回。エディタは 1 作品で 60 秒に 4 回までしか送らない)

## ソースの公開 (AGPL 13 条)

AGPL 13 条により、ネットワーク越しに利用させる場合はソースの入手経路を示す必要がある。
画面からは次の 2 か所でこのリポジトリへ辿れる (#287 / ADR 0022 の追記)。

- サイト共通のフッター (`apps/web/src/components/SiteFooter.astro`) — 一覧・作品ページなど
- エディタのアカウントメニューの「ソースコード (AGPL-3.0)」— エディタはフッターを載せない

リポジトリの場所を変えたときは `apps/web/src/lib/site/source.ts` を直す (両方がここを見る)。
