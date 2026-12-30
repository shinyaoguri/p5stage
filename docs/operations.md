# デプロイと運用

本番 (Cloudflare Workers) へのデプロイと、Worker に入れる設定。手元の開発は
[development.md](development.md) を参照。

> **版は Dev → Beta → 本番の順に進む** ([ADR 1145](decisions/1145-environment-promotion.md))。
> 通常のマージは [Dev に自動で出る](#dev-へ自動で配信する)。運営者が [Beta へ配り](#beta-を開設して配信する)、
> 確かめた版を指定した [昇格 PR](#本番へ昇格する-1250--adr-1250) をマージすると、その版だけが本番に出る。
>
> **3 環境の差と、次に出る変更は、管理者が本番か Dev の `/admin/deployments` で見る**
> ([ADR 1280](decisions/1280-deployments-page.md))。同じ版でも環境ごとに違う「使える機能」も、そこの表に出る。中身は配信が終わるたびに `deployed-versions.yml` が更新する。
> 古いままなら Actions → Deployed versions → Run workflow で読み直す (配信には影響しない)。
>
> **昇格の前に見ることは、ラベル [`release-check`](https://github.com/shinyaoguri/p5stage/issues?q=is%3Aopen+label%3Arelease-check)
> の Issue に並ぶ** ([ADR 1576](decisions/1576-checks-per-promotion.md))。「ベータに配る前に開発環境で見る」は Beta へ配ると、
> 「本番に出す前にベータで見る」は昇格すると閉じ、見終わっていない行は次へ移る。何が出るかの一覧も載る。同じワークフローが開け閉めする。
>
> **Beta の保存先は本番と共通にする** ([ADR 1214](decisions/1214-beta-shares-production-data.md))。
> 設定ファイルは本番と同じ D1・R2・Durable Objects・OAuth アプリを指す (#1215)。
> **Beta 専用の D1・R2・OAuth アプリは作らない。Beta への配信と書き込みは、本番のデータに届く。**

## 環境別の設定を検査する

[ADR 1146](decisions/1146-worker-environments.md) の Dev には CI を通った main が自動で出る
([手順](#dev-へ自動で配信する))。Beta は 2026-12-26 に開設し、運営者が選んだ版だけを配る
([手順](#beta-を開設して配信する))。使う人への案内は [environments.md](environments.md)。
Dev の本体は、`apps/web/wrangler.dev.jsonc` の `DEVELOPER_GITHUB_IDS`（GitHub 数値 ID の
カンマ区切り）に載る開発者だけが使える (#1189)。追加・削除は PR で行い、Dev に配信されると効く。
空・不正な値は設定の検査で落ち、配信されても誰も入れない。開発者以外に返すのは、ログインの往復、
配信中の版 (`/api/revision`)、公開済みの静的ファイルと「開発者専用」の案内だけ。指定を外れた本人には、
自作の退避 (作品の ZIP・ステージの詳細) が残る。素材と Cast のホストには本体の Cookie が届かないので、
素材は URL を知る人へ配り、Cast は画面だけを配ってデータを本体の API で判定する。
開放した後の Beta は招待不要で、公開作品の閲覧や制作・保存の認証条件は本番と同じ
([ADR 1136](decisions/1136-open-beta.md))。開放するまでは、Dev と同じ指定の開発者だけが使える (#1249)。
ステージの閲覧と制作は別々に段階を管理する (#1137)。制作の段階を戻す前に、
対象の環境で作者としてログインし、ステージの詳細にある「ダウンロード」から
模型の設定 (JSON) と各 GLB をダウンロードできることを確認する。編集中に保存を
拒否された場合は、画面を閉じる前に「ダウンロード」から保存できていない設定と素材を保存する。
本番に置くのはスケッチを書いて共有する部分だけで、ライブ・スタジオ・ステージ・Cast などは Beta に置く (#1168、
[ADR 1136 の追記](decisions/1136-open-beta.md))。Beta だけの機能は、作り込みが済むまで
開発者だけで使う (#1604)。本番で閉じた画面の URL は 404 にし、Beta を開放した後だけ、Beta の同じ画面への入口を出す。
Dev のデータはほかの環境に引き継がれない。Beta は本番と同じデータを扱う (ADR 1214)。
消すと同じ画面から元に戻せない操作 (作品の削除など) は、Beta では受け付けない (#1235)。Beta にしか無い機能
(スタジオなど) の削除は受け付ける (#1168)。

Beta を閉じるときは、`apps/web/wrangler.beta.jsonc` の `BETA_CLOSED` を `"true"` にして配信する (#1236)。
画面は本番の同じパスへ移り、API は断る。**ブラウザに残った未保存の下書きは本番へ移らない。** 閉じる知らせには
`https://beta.p5stage.org/edit` を添え、そこで下書きを手元に保存できることを書く。再び開くには `"false"` に戻して
配信する。急ぐときは [Beta で問題が見つかったとき](#beta-で問題が見つかったとき)。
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

英語を既定にし、日本語を `/ja/` に置く段階は `englishDefault` (#971)。提供していない環境では、何も付かない
URL が日本語のままで、`/ja/` は 404 になる。**公開した後に戻すと、共有された `/ja/` のリンクが開けなくなる。**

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

Dev と Beta の配信では、例として Beta なら `node scripts/check-environments.ts --ready beta`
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
3. 対象の main の CI の成功を確認する。Actions → Dev infrastructure → Run workflow で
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

[ADR 1190](decisions/1190-dev-auto-deploy.md)。main の CI が終わると `Deploy Dev` が起き、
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
2. Actions → Deploy Beta → Run workflow でブランチ `main` を選び、控えた SHA を入れる。入れた SHA が、Actions の一覧で
   run の題になる。空なら、いま Dev に出ている版になる (題に版は出ないので、Summary の先頭で見る)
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

**開放する。** `apps/web/wrangler.beta.jsonc` の `BETA_OPEN` を `"true"` に、`lib/release/beta-open.ts` の `BETA_OPEN` を
`true` にする PR を出し、その版を Beta に配る。本番から Beta への案内は、その版を昇格すると出る (#1604)。
それまでは `DEVELOPER_GITHUB_IDS` に載る開発者だけが使える。Dev と同じ指定にそろえる。

ルートの変更を自動で反映しないことと、版をブラウザで確かめることは、上の Dev と同じ。

## デプロイの流れ

本番へのデプロイは、昇格 PR のマージで GitHub Actions が行う (下の「本番へ昇格する」)。PR では
`verify` ジョブが、2 つの Worker をアップロードできる形にまとめられるかだけを `wrangler deploy --dry-run` で
確かめる。**本番の Worker に版は上げず、プレビュー URL も出さない** (web は ADR 0088、preview は ADR 1289)。

版を作らないので、Cloudflare の最新の版はいつも昇格の `deploy` が出した本番の版にそろい、secret を
そのまま入れられる (下記「secret を入れる・替える」)。Durable Object の migration がある PR も同じように通る
(`versions upload` では migration を適用できず code 10211 で落ちる)。

代わりに、Cloudflare の API でしか分からない失敗 (Worker の大きさの上限・バインディング先の
実在など) は PR では見えず、Dev か Beta への配信で初めて出る。本番だけの設定なら昇格の `deploy` で出る。`deploy` は preview → stats →
D1 のマイグレーション → web の順なので、web だけが拒まれると新しい preview と D1 に古い web が
載った状態で残る (直し方は下の「反映が途中で落ちたとき」。ADR 0088 の影響)。PR での確認は次のとおり。

- 見た目: `e2e` ジョブが撮って PR に貼る画面の証跡 (静止画。Gyazo)
- 動き: 同じジョブが録画から作って貼るアニメーション WebP (#297)。手で触って確かめるのは
  [PR のデモ](#pr-のデモ-1607--adr-1607) か、手元の `npm run dev`

必要な設定。GitHub の Settings → Environments の `production` に置き、許可するブランチは `main` だけにする。
承認者は置かない (昇格 PR のマージが承認にあたる。ADR 1250)。無いと本番への反映は失敗で止まる。

| 種別 | 名前 | 用途 |
|---|---|---|
| secret | `CLOUDFLARE_API_TOKEN` | デプロイ・アップロード・D1 のマイグレーション適用 (**Account / D1 / Edit** の権限が要る。無いと migration が 7403 で落ち、本体 (web) をデプロイせずに deploy ジョブが失敗する — ADR 0105) |
| secret | `CLOUDFLARE_ACCOUNT_ID` | 同上 |

独自ドメインは各 `wrangler.jsonc` の `routes` に `custom_domain: true` で宣言してあり、
DNS レコードと証明書は初回デプロイ時に Cloudflare が作る。ダッシュボードでの手作業は要らない
(ゾーン `p5stage.org` が Cloudflare にあることが前提)。

## 本番へ昇格する (#1250 / ADR 1250)

**本番へ届く経路は、運営者がマージする昇格 PR だけ。** 通常のマージは Dev までで止まる。昇格 PR を作るのも
マージするのも運営者で、エージェントは行わない ([agent-operations.md](agent-operations.md))。

1. 確かめたい版を [Beta に配る](#beta-を開設して配信する)
2. 実物の Beta で確かめる。`https://beta.p5stage.org/api/revision` の `sha` が、配った版と同じことも見る
3. その `Deploy Beta` の run の Summary か、「本番に出す前にベータで見る」の Issue にあるリンクを開く。`.github/promotions/<SHA>.json` の作成画面が、SHA と run の
   番号を埋めた形で開くので、`checked` に確かめたことを書き、新しい枝で PR にする。中身は次の形

   ```json
   {
     "sha": "<Beta で確かめた 40 桁の SHA>",
     "betaRun": 12345,
     "checked": "ログイン・保存・再表示・ライブを確かめた"
   }
   ```

4. PR のタイトルを、同じ Summary にある `chore(release): <SHA の先頭 7 桁> を本番へ昇格する` にし、`no-issue` ラベルを
   付ける。タイトルの形が違うと CI が落ちる。作った後に直したときは、`checked` を書き足すコミットを同じ枝に足して CI を
   動かし直す (失敗した run の再実行は、前のタイトルのまま検査する)。`ci-gate` が、Beta の記録と一致し、ほかの変更が混ざっていないことを確かめる。
   作品のコードは変わらないので E2E は走らない
5. **自動マージを使わず、運営者が自分でマージする。** `Promote to Production` が指定した版だけを反映する
6. `https://p5stage.org/api/revision` の `sha` が、指定した版になったことを確かめる

例えば Beta で B を確かめている間に main が C へ進んでも、本番に出るのは B。Beta を C に替えると、B の昇格 PR は
通らなくなる。C を確かめ直して、新しい昇格 PR を作る。

反映の順は preview → stats → D1 → web で、手順は `.github/workflows/deploy.yml` (Actions での名前は Production deploy steps) の 1 つ。Beta への配信と本番への反映は
同じ列に並び、同時に 1 つしか走らない。進行中のものは取り消されない。

**移行 (マイグレーション) は、Beta に配った時点で本番の D1 に当たる** (ADR 1214)。先に本番へ出ている必要がある変更
(コードから列を外す → 列を落とすマイグレーション。ADR 0051) は、1 つ目が**本番に**出たのを確かめてから、2 つ目を Beta へ配る。

**本番は Beta と同じか、それより古い版になる。** 保存するデータは共通なので、次の 2 つは 2 回に分けて昇格する。

| 変更 | 1 回目の昇格 | 2 回目の昇格 |
|---|---|---|
| 保存する形を変える (例: `.pack`) | 新しい形を読めるようにする | 新しい形で書き始める。先に Beta で書くと、本番で開けない |
| Durable Object (ライブ・Gist への送信) を変える | 新旧どちらの呼び方も受けるようにする | 新しい呼び方を使う。Beta が呼ぶのは本番のコードなので、先に使うと Beta で動かない |

先行機能だけが使うデータは、`required_feature` の印を付ければ分けなくてよい (ADR 1214)。

### 通常マージの反映から切り替える

`Deploy Beta` で 2 回配信でき、実物の Beta を確かめた後に、切り替えの PR (#1250) をマージする。

1. マージの直前の `https://p5stage.org/api/revision` を #1147 に残す。最初の昇格までは、この版が本番に出続ける
2. `CI / Deploy` の main の run が動いていないことを見て、マージする
3. マージの CI に `deploy` が無く、本番の `sha` が 1 のままであることを確かめる
4. リポジトリ変数 `DEPLOY_MODE` を `scheduled` にする。切り替え前の `CI / Deploy` の run を再実行すると、その古い版が
   本番に出てしまうため。古い run は当時のワークフローで動き、この値なら反映を見送る。再実行できるのは
   [最初の実行から 30 日まで](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
   なので、30 日たったら消す。新しい経路はこの変数を読まない (`DEPLOY_FREEZE` は使い続ける)
5. 切り替えを含む版を Beta へ配り、確かめてから、上の手順で最初の昇格をする。結果を #1147 に残す

戻すときは、`DEPLOY_MODE` を消してから、切り替えの PR を revert する PR をマージする。その時点で main の先端が、Beta を
経ずに本番へ出る。

### 凍結を始める・終える

凍結は、リポジトリ変数 `DEPLOY_FREEZE` に値を入れて始める。未設定・`false`・`0`・`no`・`off` は凍結しない。それ以外は
凍結する。Beta への配信と本番への反映の両方が止まり、例外は無い。変えるのは持ち主で、エージェントは変えない。

```bash
gh variable set DEPLOY_FREEZE --body "2027-01-20 の授業"
```

1. 上のコマンドで始める。**始めるのは、止めたい時刻より 1 時間は前にする。** 変数が読まれる時点は公式の文書に
   書かれておらず、すでに走っている run には効かないことがある
2. `Promote to Production` と `Deploy Beta` が動いていたら、終わるのを待つ (途中で取り消さない)
3. 凍結中も、通常のマージと Dev への配信は続く。昇格 PR はマージしない。マージすると反映の run が失敗で終わる
4. 終えるときは消す。凍結中に昇格 PR をマージしていたら、消した後に、失敗した `Promote to Production` の run を
   運営者が全部のジョブごと再実行する (再実行で変数が読み直されるかは公式の文書に無い。凍結中と出続けるなら、
   いまの Beta に新しい版を配り直して昇格する)

   ```bash
   gh variable delete DEPLOY_FREEZE
   ```

### Beta で問題が見つかったとき

**昇格しない。** 本番には前の版が出続け、手当ては要らない。直しの PR をマージし、Dev に出た版を Beta へ配り直して、
はじめから確かめる。前に確かめた記録は、新しい版の昇格には使えない。

Beta は本番と同じ作品を保存するので、**作品を壊す不具合なら、直すより先に Beta での保存を止める。** 運営者が行う。

1. Cloudflare の画面で Worker `p5stage-web-beta` の Deployments を開き、前の版へ
   [戻す](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)。いちばん早い。
   D1 は戻らないので、移行を含む版なら、前の版が今のスキーマで動くことを確かめる
2. 前の版にも同じ問題があるか、分からないなら、Beta を閉じる (`BETA_CLOSED` を `"true"` にする PR を出し、Dev に出た後に
   Beta へ配る)。凍結していると配れない
3. 影響した作品を調べる。作品のコードは上書きせず版を積み重ねているので、作品ページの履歴で前の版を開き、
   作者がそのコードを保存し直せば戻る
4. 起きたこと・対象の SHA・影響した範囲・直した版を Issue に残す。利用者の名前や作品の中身は書かない

### 上演や授業の最中に障害が起きたとき

**動いている画面を閉じない・読み直さない。** 読み込み終えた作品はブラウザの中で動いているが、読み直すと本体から
取り直すので、開けなくなることがある。Cast の投影は通信が切れても続くが、作品の差し替えと出力窓を開く操作には
通信が要る (ADR 0081 の 2026-12-27 の追記)。

1. 現地では、いま動いている画面をそのまま使う。保存できないときは、エディタを開いたまま、コードを手元に写す
2. 運営者は凍結を始め、別の版が重ならないようにする。Beta への配信も止まる
3. 直前の昇格が原因なら、次の「緊急に直す」の 1 で前の版へ戻す。上演の最中に新しい版を出して直そうとしない
4. 終わったら凍結を解き、直した版を Beta から出し直す。稼働状況ページに載った障害の記録にも、原因と影響を書く

### 緊急に直す

障害とセキュリティ対応でも手順は同じで、確かめていない版は本番に出せない。

1. 直す前に影響を止めるなら、次のどちらかを選ぶ
   - 問題の版だけに原因があれば、本体を前の版へ戻す (`npx wrangler rollback --cwd apps/web`)。D1 は戻らないので、前の版が
     いまのスキーマで動くことを先に確かめる。**戻してよい範囲は [リリース](#リリース-版のタグ) の節の制限に従う**
   - 続けて別の版が出るのを止めるなら凍結する
2. 直しの PR をマージし、Dev に出たら Beta へ配る。凍結していたら、配る前に解く
3. 直した所と、ログイン・保存・作品ページを Beta で確かめ、昇格 PR をマージする。Beta にはまだ本番に無いほかの変更も
   入っている。範囲は `Deploy Beta` の Summary の差分で見る

### 反映が途中で落ちたとき

順は preview → stats (専用の D1 と Worker) → 本体の D1 → web。前の段が落ちたら後の段は出ない (ADR 0105)。`deploy` の
ジョブでどのステップが落ちたかを見る。web まで通らなかった SHA は「反映済み」に数えないので、版のタグも付かない。

| 落ちたステップ | 本番に残っている状態 | 利用者への影響 |
|---|---|---|
| 反映してよいか確かめ直す | すべて前のまま | 無し |
| preview | すべて前のまま | 無し |
| stats | preview だけ新しい | 本体と実行環境は、どちらが先に新しくなっても動くように作ってある |
| web (D1 の適用) | preview と stats が新しい。D1 は、失敗したマイグレーションの手前まで当たっている (ふつうは Beta への配信で適用済み) | 前の本体が新しいスキーマで動く。列や表を消すマイグレーションなら壊れうる (2 段に分けて防ぐ — ADR 0158) |
| web (デプロイ) | preview・stats・D1 が新しく、本体だけ前のまま | 同上 |

1. 本体が動いているかを `https://p5stage.org/api/health` と、ログイン・保存・作品ページで確かめる。壊れていれば
   障害として扱う
2. 原因を分ける。Cloudflare 側の一時的な失敗や権限 (7403) なら、直ったところで、落ちた `Promote to Production` の run の
   失敗したジョブを運営者が再実行する。対象の SHA は変わらず、適用済みのマイグレーションは読み飛ばされる
3. コードやマイグレーションの誤りなら、直す PR をマージし、Beta で確かめて新しい昇格 PR を出す。Beta をすでに別の版へ
   進めていて再実行が通らないときも、いまの Beta の版を確かめて昇格する。**落ちた SHA より古い SHA は出さない**
   (D1 が先に進んでいる)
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

## PR のデモ (#1607 / ADR 1607)

PR を出すと、マージ前のアプリに触れるデモが `https://pr<番号>-demo.p5stage.org` に出る。PR の画面の
「View deployment」から開く。GitHub のログインで持ち主だと確かめる (ADR 1617) ので、覚えるものは無い。見本の作品と偽の GitHub で動き、本番のデータには届かない。
同時に置けるのは 10 個で、番号の最後の 1 桁が同じ新しい PR に場所をゆずる。

### 用意する (1 度だけ・持ち主)

1. **場所と入口を作る。** `npx wrangler login` した手元で、最新の main から打つ。Worker が 11 個できる。

   ```sh
   npm ci && node scripts/demo.ts setup
   ```

   はじめに、デモ専用の OAuth アプリの登録画面へのリンクが出る。名前と戻り先は入っているので、そのまま登録し、次の画面に出る
   Client ID と、「Generate a new client secret」で出る Client secret を順に貼る。どちらも保存しなくてよい。最後に**ファイアウォールの規則**が出る。
2. **ファイアウォールの規則を入れる。** Cloudflare の `p5stage.org` の
   [Security rules](https://dash.cloudflare.com/?to=/:account/:zone/security/security-rules) → Create rule → Custom rules。
   名前は「PR のデモ」にする。条件は選択欄を使わず、「Expression Preview」の横の「Edit expression」を押して規則を貼る。
   Action は Block にして Deploy する。
   これが無い間もデモは守られるが、断った要求も Worker の回数に数えられる。
3. **CI に渡す鍵を作る。** 1 のあとに作る (Worker が無いと選べない)。Cloudflare の
   [Account API tokens](https://dash.cloudflare.com/?to=/:account/settings/api-tokens) で 1 個だけ作る。範囲は「Specified Workers」で
   `p5stage-demo-0`〜`p5stage-demo-9` の 10 個、権限は「Individual Workers」の Editor だけ。入口 (`p5stage-demo-gate`)・D1・R2・ルート・ほかの Worker の権限は付けない。
4. **GitHub に登録する。** Settings → Environments に `demo` を作り、secret を 2 つ入れる。

   | secret | 中身 |
   |---|---|
   | `DEMO_CLOUDFLARE_API_TOKEN` | 3 で作った鍵 |
   | `DEMO_ACCOUNT_ID` | p5stage.org を管理する Cloudflare アカウントの ID |

5. **動かす。** Settings → Secrets and variables → Actions → Variables に `DEMO_ENABLED` = `true` を入れる。次に出した PR から効く。

### 確かめる・止める・戻す

- **守りを確かめる**: シークレットウィンドウで `https://pr1-demo.p5stage.org/` を開くと、Cloudflare の「Blocked」の画面が出る。
  GitHub のログインに移ったら、規則がまだ効いていない
- **止める**: `DEMO_ENABLED` を消すと、新しいデモは出ない。今あるデモも閉じるなら、Cloudflare で `p5stage-demo-gate` のルートを外す
- **通行証をすべて無効にする**: OAuth アプリの client secret を作り直し、`node scripts/demo.ts setup` を打ち直して、規則も貼り直す。
  今あるデモは見本に置き換わる
- **「今ありません」と出る**: ほかの PR に場所をゆずった。PR の Checks で Demo を Re-run する
- **入口を直したとき** (`apps/demo-gate`): CI は配らない。main に入った後、持ち主が
  `npx wrangler deploy -c apps/demo-gate/wrangler.jsonc` を打つ。通行証はそのまま使える

## 研究用の統計の受け口 (#824 / ADR 0126)

`apps/stats` の Worker `p5stage-stats` が `https://stats.p5stage.org/v1/events` で受ける。
本体とは別の Worker で、研究用の D1 `p5stage-stats` に触れるのはこの Worker だけ。

- **数えるのは `STATS_ACCEPTING` が `"true"` のときだけ** (`apps/stats/wrangler.jsonc` の vars)。
  本番は `"false"` で出してあり、受け口は検証だけして 204 を返す。所属機関の倫理審査で
  オプトアウト方式を確かめてから、人が出す PR で `"true"` にする (ADR 0126 決定 8)。止めるときも
  同じ値を `"false"` に戻す PR を出す。作品ページからの送信は、別に、プライバシーポリシーの版が
  `null` の間と、本体の `PUBLIC_STATS_ORIGIN` が空の間は始まらない。**審査の確認が済むまでは空にしておき**、
  受け口を `"true"` にするのと同じ PR か、その後に `https://stats.p5stage.org` を入れる (#1335)
- **集めるものの説明とアカウントの操作は、送り始めるときに出る** (`/privacy#research-stats`。#1343)。始める PR では、
  `components/legal/ResearchStats{Ja,En}.astro` が審査で認められた内容と合うかを読み、ポリシーの版の日付も改める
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
- **保持**: 月次の件数は期限を定めず残す。ログイン中の人の操作の記録 (`log_visits`・`log_events`) は、訪問の
  始まった日から 5 年で消す (ADR 0815 決定 6)。受け口の Worker の Cron (毎日 03:17 JST、
  `wrangler.jsonc` の `triggers`) が流し、1 回失敗しても翌日に消える。止まっていないかは、ダッシュボードの Worker
  `p5stage-stats` の Cron の実行履歴で見る (呼び出しのログは残していないので、成否だけが分かる)
- **消えるまで**: 消した行は D1 の Time Travel で 30 日は復元できるので、完全に消えるのは削除から
  30 日後。D1 の手作業のバックアップ (`wrangler d1 export`) は取らない
- **複製 (書き出した CSV)**: 置き場所は研究の担当者が決めて記録する。月次の件数の CSV に期限は無い
- **保持の期間を変える**: `apps/stats/src/log-store.ts` の `LOG_RETENTION_YEARS` と、この節と
  プライバシーポリシーの記載をそろえて変える

### ログイン中の人の操作の記録 (#1340 / ADR 0815)

作品ページが本体の API (`/api/research/`) へ送り、本体が研究用の Worker に渡す。読み書きの本体は `apps/stats/src/log-store.ts`、記録できる種類と値は
`packages/shared/src/research-log.ts`。

- 書くのも読むのも `p5stage-stats` だけ。外からの要求では届かず、本体が service binding で `ResearchLog` を呼ぶ
- 利用者の ID を持つのは `log_owners` だけ。**研究のために読むときは、`log_owners` と `owner_id` を使わない。**
  同じ人の別の訪問を結び付けてよいのは、本人の取り出しと削除だけ
- `STATS_ACCEPTING` が `"true"` でない間は、訪問も操作も入らない。止める・取り出す・消すは、その間も効く
- 本体は service binding `RESEARCH_LOG` で研究用の Worker を呼ぶ (本番だけ。#1341)。本番への反映は研究用の Worker が先なので、手順は変わらない
- **研究用に書き出す**: `npm run stats:export -- --log <フォルダ>`。初めは空のフォルダを渡し、次からは同じフォルダを
  渡す。増えた訪問だけを足し、研究用の D1 から消えた訪問 (本人が消した・5 年を過ぎた) を手元からも消す。
  1 行が 1 つの訪問の JSON Lines を、始まった日ごとに置く。持ち主番号と利用者の ID は読まない。出るのは受け付けを
  終えた訪問だけなので、始まってから最長 2 日ほど遅れる
- **書き出したフォルダ**: 本人の削除が届くように、コピーを増やさず、分析の前と少なくとも週に 1 回そろえ直す。置き場所は
  研究の担当者が決めて記録し、リポジトリの中に置かない
- EU・EEA と国の分からない接続からは、件数も操作も入れない (`packages/shared/src/research-region.ts`)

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
- 値を変えても、merge では効かない。Beta は `Deploy Beta`、本番は昇格で、それぞれの版と一緒に変わる
- 値は `apps/web/wrangler.jsonc` と `apps/web/wrangler.beta.jsonc` の `vars` に、同じ PR で同じ値を書く。Beta は本番と
  同じ作品を保存するため。食い違うと環境の設定の検査 (`scripts/environments.ts`) が落ちる

### Dev で確かめる (#909)

Dev では開発者 (`DEVELOPER_GITHUB_IDS`) の全員が push の経路で保存する。Dev は専用の OAuth App (`gist` の権限だけ) と
実際の GitHub を使うので、本番の既定を変える前に、実物で送れることと、Worker の CPU とメモリに収まることを見る。

1. `https://dev.p5stage.org` で新しい作品を保存する (初回は PATCH と同じく、その場で Gist ができる)
2. 中身を変えて実行するのを、間をあけずに 10 回くり返す (続けて実行した版も残る — ADR 1228)。1〜2 分待ち、作品の Gist の Revisions に 10 版が
   実行した順に並ぶことを見る。続いた分は 30 秒ごとに 1 組で送る (ADR 0913) ので、ブラウザの開発者ツールのネットワークに
   `runs` への要求が 1 回か 2 回だけ出る
3. 中身を変えて実行する (または ⌘S)。待たずに Gist に届くことを見る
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

## 授業の規模を測る (#801)

一斉に作品を開く・保存が届く・切れて繋ぎ直す場面を、50・100・500 人の順に試す。使うのは合成の作品 30 点と
計測専用の Worker だけで、本番・Beta・Dev と本物の GitHub には触らない。

```sh
npm run measure:class                              # 手元の wrangler dev。2 分ほど
npm run measure:class -- --people 50 --skip-build  # 直しながら試すとき
```

**手元の数字は、1 台のマシンで受ける側と送る側の両方を動かした値。** 変更の前後の比較と、取り残し・失敗が
0 件であることの確認に使う。応答の速さの見込みは Cloudflare で測る。

### Cloudflare で測る

**持ち主が決めたときだけ行う。** 本番と同じアカウントに、測る間だけ専用の Worker・D1・R2 (名前は
`p5stage-load-test` で始まる) と `load-test.p5stage.org` の経路を作り、終わったら消す。

1. 授業・上演・配信の作業と重ならない時間にする。`npx wrangler login` を済ませた手元の端末を使う。
2. `npm run measure:class -- --cloudflare --json class.json` を実行する。作る・測る・消すまで続けて進み、
   最後に表と Worker の CPU 時間が出る。経路が行き渡るまでは、測り始めずに最長 2 分ほど待つ。
3. Cloudflare の画面で、同じ名前の Worker・D1・R2 と経路が残っていないことを見る。途中で落ちて残ったら
   `npm run measure:class -- --clean` で消す。R2 に中身が残って消せないときは画面から空にする。
4. 結果を #801 に、手元の値と分けて書く。

遅い・失敗する場所は、表のこの列で分ける。

| 列 | 長い・多いとき |
|---|---|
| 送る側の遅れ | 測る端末の処理が追いついていない。この場面の時間は本体の遅さとして読まない |
| 要求 p50 が長く、うち Worker が短い | 回線・接続の待ち |
| うち Worker が長く、D1 往復も長い | D1 との往復。場所は「応答した場所」に出る |
| 失敗の理由 | `fetch failed` の後ろの番号。`UND_ERR_CONNECT_TIMEOUT` は繋げない、`ECONNRESET` は途中で切られた |

止まる条件は `scripts/class-load.ts` の `DEFAULT_LIMITS` が持つ。要求と接続の合計 20,000 件、15 分、1 つの場面の
失敗 2 % のどれかで、その先へ進まない。1 回の実測は手元で 13,848 件で、
[Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) の月の込みの量 (Workers 1,000 万件・
Durable Objects 100 万件・D1 の読み取り 250 億行) の 1 % に届かない。込みの量を使い切った月でも 1 回 0.1 ドル未満。

- 要求には 1 回ごとに作る合言葉が要る。持たない相手には、どのページも 404 を返す。
- 保存は「コピーを R2 に置き、D1 の指す版を進め、開いている人へ知らせる」まで。Gist への書き込みは含まない。
- 送る側は 1 台なので、500 台の端末の描画・学校の回線の混み具合は分からない。

## リリース (版のタグ)

版はタグ (`v0.x.y`) と GitHub Release だけで表し、リポジトリのファイルは変えない (ADR 0049)。
出すのは `.github/workflows/release.yml` で、人がタグを打つことはない。

- **日次で出る。** 本体 (`web (本体) をデプロイ`) を最後に実際に出した `deploy` の SHA (= 本番に
  出ている SHA) に打つ。main の先端でも、昇格 PR のマージでもない。Dev と Beta の配信は数えない。
  反映した SHA は `deploy` のジョブの名前から読む (#832)。途中で落ちた反映は数えない (#667)
- **上げ幅は squash の題で決まる。** 前の版から 0.x の間は `feat` と `!` で minor、`fix` と
  `perf` で patch。どれも無い日は出ない。ノートも同じ題から組む (`scripts/release.mjs`)
- **急ぐときは PR に `release:now` ラベルを付けて merge する。** その PR を含む版が本番へ昇格したところで、
  日次を待たずに出る。早まるのは版だけで、昇格は早まらない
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
上げない (`wrangler deploy --dry-run` だけ — #347) ので、最新の版はいつも昇格の `deploy` が
出した本番の版で、そのまま通る。入れた後、最新のデプロイが secret の変更の版で 100% に
なっていることを確かめる。

```bash
npx wrangler deployments list --cwd apps/web
```

#### 「latest version … isn't currently deployed」で拒まれたら

```
✘ [ERROR] Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed.
```

最新の版が本番の版と食い違っている (誰かが手で `wrangler versions upload` した、#1289 より前に
PR の CI が上げた版が残っている、`wrangler rollback` で前の版へ戻した、など)。そのまま通すと
本番に出ていないコードが出てしまうので、wrangler (API) が拒んでいる。**最新の版を本番の版に
そろえてから**入れ直す。

**`wrangler rollback` の後は下の手順を使わない。** 昇格の `deploy` を再実行すると、戻したばかりの
コードがまた本番に出る。戻した原因を直した版を昇格し (その `deploy` で最新の版 = 本番の版に
なる)、それから `secret put` する。

1. 最新の `Promote to Production` の run を確かめる。**最新でない run は、反映済みより古い版として止まる**。
   run の SHA が、いま本番に出ている SHA (`https://p5stage.org/api/revision`) と、いま Beta に出ている SHA の両方と
   同じことを見る。Beta が先に進んでいれば再実行は通らないので、2 の代わりに、いまの Beta の版を確かめて昇格する。
   切り替えの後にまだ一度も昇格していないときも同じ

   ```bash
   gh run list --workflow promote-production.yml --branch main --limit 1
   ```

2. その run を運営者が全部のジョブごと再実行する。凍結中は通らない。
   `wrangler deploy` が同じコードで版を作って 100% 出すので、最新の版 = 本番の版になる。
   D1 のマイグレーションは適用済みが読み飛ばされる

   ```bash
   gh run rerun <run の ID>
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

## 1 人が使える量の上限 (#1283 / ADR 1283)

持てる数 (`lib/limits/creation.ts`) と 1 日の量 (`lib/limits/daily-usage.ts`) の上限は、D1 で数える。設定も
ダッシュボードでの作業も要らない。

- 値を変えるときは定数を直し、ADR 1283 と `docs/requirements.md` の数も合わせる
- 「1 日に…上限に達しました」と問い合わせが来たら、日本時間の 9 時に数え直すことを伝える。今日の量は
  `daily_usage` の `amount` (`create` は個数、`upload` はバイト数)
- `daily-usage` のエラーがログに続くときは、数えられずに通している

## 通報の確認 (#451 / #529 / #535 / #1540 / ADR 0085・0120)

管理者は `/admin/reports` で、片付いていない通報のある作品・スタジオ・感想・個人のコレクションを見る (認可は `/admin` と同じ
`ADMIN_GITHUB_IDS`。ヘッダーからのリンクは無い)。種類の列で見分ける。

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
- 個人のコレクションの「非表示にする」は、消さずに、持ち主以外にはページも一覧も見せなくする。中の作品は
  変わらない。運営にもページが見えなくなるので、説明の全文を管理画面に出している。別々の 3 人の通報が
  たまったときの仮の外しは、プロフィールの一覧から外すだけで、URL からは開ける
- 異議は利用規約第 7 条の窓口で受ける。画面からの異議の申し立てはまだ無い
- 片付けた通報は、片付けてから 90 日で日次の Cron が消す (ADR 0138)。ただし外したままの作品・制限中の
  スタジオ・非表示の感想とコレクションの通報は、処分が続く間は残る。戻すか対象が消えた後の日次で、期限を過ぎた分が消える。
  処分を戻した後も異議に答える材料を残したいときは、戻す前に手元へ控える
- 通報の頻度の上限は `REPORT_RATE_LIMITER` (1 人あたり 60 秒に 10 回)。いいねの上限と
  同じ作りで、`namespace_id` を分けている (上の節の注意がそのまま当てはまる)。感想を書く頻度の
  上限は別の `FEEDBACK_RATE_LIMITER` (1 人あたり 60 秒に 10 件)、作業中だけの画像 (ADR 0144) を送る上限は
  `LIVE_FRAME_RATE_LIMITER` (1 人あたり 60 秒に 20 回。エディタは 1 作品で 60 秒に 4 回までしか送らない)

## 外形監視と食い違う変更をする (#1302 / ADR 0050)

[p5stage-status](https://github.com/shinyaoguri/p5stage-status) は、本番の URL・応答の形・本文の文字列で障害を判定する。
見ているものは `.upptimerc.yml` と `scripts/http-check.mjs` が正本。こちらの変更でそれが変わると、開けているのに障害と
記録され、稼働率も下がる。

食い違いは両方の CI が止める。

- **p5stage の PR**: `e2e/monitoring.spec.ts` が監視の今の設定を読み、E2E で立てたサイトに当てる
- **p5stage-status の PR**: 変えた設定を、今の本番と p5stage の main の両方に当てる

監視が見るのは本番で、main より古い。**新旧どちらの版でも通る形を挟んで、次の順に変える。**

| 変えたいこと | 順番 |
|---|---|
| 目印を別のものに替える | 1. 新しい目印を足す (古い目印も残す) → 2. それを本番へ昇格する → 3. p5stage-status の目印を替える → 4. 古い目印を消す |
| ページや API をなくす | 1. p5stage-status から監視を外す → 2. こちらで消す |
| 監視するページや API を足す | 1. こちらで足して本番へ昇格する → 2. p5stage-status に監視を足す |

新しい目印が本番にも main にも既にあれば、3 から始めてよい。目印には、見た目を変えても残るもの (正規 URL など) を選ぶ。
昇格は運営者が行うので、エージェントは 1 の PR で止めて、残りを Issue に書く。

## ソースの公開 (AGPL 13 条)

AGPL 13 条により、ネットワーク越しに利用させる場合はソースの入手経路を示す必要がある。
画面からは次の 2 か所でこのリポジトリへ辿れる (#287 / ADR 0022 の追記)。

- サイト共通のフッター (`apps/web/src/components/SiteFooter.astro`) — 一覧・作品ページなど
- エディタのアカウントメニューの「ソースコード (AGPL-3.0)」— エディタはフッターを載せない

リポジトリの場所を変えたときは `apps/web/src/lib/site/source.ts` を直す (両方がここを見る)。
