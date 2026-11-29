# p5stage 実装計画 (ロードマップ)

要件は docs/requirements.md が正本。ここは v1 (MVP) までの実装順序と各フェーズの
完了条件を定める。進捗と課題は各フェーズの Issue / PR に記録する。

原則: フェーズは縦に薄く切る (各フェーズの終わりに動くものがある)。
canvastage からの移植は「動くものを最小変換で持ち込み、p5stage の設計 (別オリジン実行・
マルチファイル・マニフェスト) に合わせて段階的に作り替える」方針。

## Phase 0: 基盤

プロジェクトの骨格と、監査で見送った標準項目の解消。

- モノレポ構成の決定 (app / preview / workers の分割方針) → **ADR 0005**
- フロントエンドフレームワークの選定 (素の DOM 継続 or 導入) → **ADR 0004**
- 配信基盤を Pages から Workers (static assets) へ → **ADR 0006**
- TypeScript + Astro/Vite + ESLint + Prettier + Vitest の雛形
- CI (.github/workflows/ci.yml: lint / format / typecheck / test / build) → 監査 deferred の ci-workflow-exists / test-dir-exists を解消
- .github/dependabot.yml → 同 dependabot-config を解消
- Cloudflare Workers のデプロイパイプライン (main → 本番 / PR → バージョンプレビュー)
- 完了条件: 空のアプリが CI green で本番 URL に出る

## Phase 1: エディタコア (ローカルで完結)

canvastage 移植の中核。保存機能なしで「書いて実行できる」まで。

- code-editor (透過 Monaco + テーマ) / preview (iframe ダブルバッファ + console / input の 2 ブリッジ) / transitions / settings の移植
- **実行 iframe を別オリジン配信に載せ替え** (canvastage の same-origin 設計は踏襲しない。
  postMessage + origin 検証、sandbox 属性の確定) → **ADR 0007**
- マルチファイル対応 (既定 3 ファイル + 任意テキストファイルの追加・削除。Monaco はファイルごとにモデルを分け undo 履歴を独立させる)
- p5.js の補完 (`@types/p5` をビルド時に束ねて言語サービスへ配る。赤線を戻すのは
  設定パネルのトグルとして後から — #104) → **ADR 0021**
- ドラフト自動保存 (IndexedDB) の**新規実装** (canvastage に相当実装は無い。汎用ストア `idb-store.ts` のみ流用)
- 完了条件: ログイン無しで p5.js スケッチを書き、別オリジン iframe で実行・ドラフト復元できる

## Phase 2: 認証と保存 (Gist 正本)

- GitHub OAuth (scope=gist、popup + state 検証)。クライアント側は canvastage を移植、
  コールバックは Pages Functions ではなく Astro の API ルートとして書き直す (ADR 0006)。scope の意味の明示 UI
- セッションは `__Host-` プレフィックスの cookie に限り、状態を変える API は
  `Origin` / `Sec-Fetch-Site` を検証する (実行オリジンが same-site サブドメインで
  `SameSite` に頼れないため) → **ADR 0008**
- Gist create / debounce PATCH (canvastage gist.ts の状態機械を移植・拡張)
- 正本の出入り: **外部にある自分の Gist をそのまま正本として取り込む** (adopt) と、
  作品を Gist から切り離す (detach)。切り離しは配信のポインタごと外し、次の保存で
  新しい Gist を作る。他人の作品を持ち込む道は fork と D1 の系譜が受け持つ
  (Phase 4 / #44) → **ADR 0012**
- D1 メタデータ (作品・ユーザー・公開範囲) と作品ページ
- **配信層と作品ページは一体で作る** (当初は「作品ページの最小版」と「キャッシュ層」に
  分けていたが、配信の骨格が無いと作品ページは必ず一度壊れた形で本番に出るため統合した)。
  閲覧経路から GitHub を外し (D1 のポインタ → R2 の不変オブジェクト)、鮮度は保存時の
  更新と閲覧時の conditional GET + ETag、消えた Gist は 404 tombstone → **ADR 0011**
- **通しの E2E**: ログインから閲覧までを実ブラウザで踏む。GitHub を叩くのは Worker なので
  ブラウザ側では差し替えられず、**宛先ごとテストダブルへ向ける** (受け付けるのはループバックの
  宛先だけ) → **ADR 0013**
- 完了条件: ログイン → 作成 → 保存 (Gist リビジョン) → 別ブラウザの作品ページで閲覧、まで通る

## Phase 3: アセット (ADR 0003)

- R2 CAS (sha256 キー) + アップロード Worker (検証・dedup・クォータ)
- assets.json マニフェストの読み書きとスキーマ検証 (手書き — ADR 0003 の 3-2 補足)
- エディタのアセット管理 UI (アップロード・一覧・削除)
- 実行時のファイル名 → blob URL 解決 (buildHtml 拡張)
- D1 台帳 (blobs / 参照テーブル) と GC バッチ (参照カウント + 猶予期間)
- 完了条件: 画像・3D モデルを使う作品が保存・閲覧・過去リビジョン再現まで通る

## Phase 4: 共有体験 (p5stage の差別化の中核)

- **リビジョン履歴の閲覧** (4-1): D1 の台帳 (`gist_revisions`) + `?rev=<sha>` +
  履歴 UI。過去の版は台帳と R2 だけで解決し、GitHub へは行かない → **ADR 0016**
- **準リアルタイム同期閲覧** (4-2): 保存 → Durable Objects → **hibernate する
  WebSocket** で配信。流すのはリビジョン SHA だけで、中身は 4-1 が開いた解決経路に
  乗せる (`/api/sketches/:id/revisions/:rev`)。SSE を退けたのは、接続している間ずっと
  duration 課金が乗り**繋ぎっぱなしの閲覧者 1 人で無料枠が尽きる**ため → **ADR 0017**
- **フォーク** (4-3): 系譜の正典は D1 (`forked_from_*`)。他人の作品は Gist fork API、
  自分の作品からの派生は新規 Gist の作成 (自分の Gist は fork できない — #44)。
  他人の blob を自分に計上する唯一の経路でもある → **ADR 0018**
- **サムネイル** (4-4): プロトコル版 3 の `capture` / `thumbnail` で別オリジン iframe から
  PNG を受け取り、`thumbs/<gistId>/<revision>.png` として R2 へ。作品ページの OGP に出す。
  **Cloudflare Images は使わない** — 撮る側で 1 枚に正規化する (ADR 0019)。
  版を上げると実行が止まる作りだったので、先に本体の版判定を範囲へ直した (4-4a)
- 完了条件: 作者がライブコーディングし、閲覧者が数秒遅れで追従できる

**限定公開 (secret gist + 注意書き) は Phase 2 で完了済み**。`visibility` の 2 段階・
secret gist の作成・作品ページの注意書き・`noindex`・`private, no-store` まで
2-4 までに入ったため、この Phase の項目から外した。

## Phase 5: 発見 (ギャラリー)

発見の線を 1 本ずつ縦に切って足す。「今」(新着)・「誰」(作者)・「何について」(タグ)・
「言葉」(検索) の 4 本で、どれもログイン無しで辿れる。

- 全体一覧 (新着) / ユーザーページ (`/@<login>`) / タグ (`/tags/<tag>`)
- **検索** (`/search`): D1 の FTS5 (trigram) に題・説明・タグの索引を置き、
  日本語でも部分一致で引く。索引の同期はトリガー → **ADR 0020**
- 一覧のページングとサイト共通ヘッダーは、次の「UI 刷新」の最初の縦切り (U-1) へ移した
- 完了条件: ログイン無しで作品を発見 → 閲覧 → (ログインして) フォークの動線が通る

## UI 刷新 (#163)

発見の 4 本が揃ったところで、一覧を「たくさんのキャンバスが並ぶフィード」に作り替える
(YouTube / Pinterest の一覧の密度)。**今ライブで編集されている作品がひと目で分かる**ことが
p5stage の差別化 (ライブコーディング) を入口で見せる手段になる。決めたことと却下した案は #163。

- **U-1 サイトの骨格**: 共通ヘッダー (検索・作る・ログイン) / 画面いっぱいの幅 /
  カーソル型のページ送り (`?before=<updatedAt>.<id>`)。**JS が無くても「もっと見る」の
  リンクで辿れ**、無限スクロールはその上に乗る
- **U-2 ライブの表示**: 「直近 N 分以内に版が進んだ」作品に印を付け、トップに棚を置く。
  在席は取らない (費用ゼロの近似で足りる)
- **U-3 ホバー再生**: 普段は静止画、マウスを乗せた 1 枚だけを別オリジンの iframe で動かす。
  全カードの同時実行はしない (WebGL の上限・CPU・Workers のリクエスト枠)
- **U-4 絞り込みと並び替え**: タグのチップの行 / 新着・ライブ中の並び替え
- **U-5 視聴ページ**: 大きなキャンバス・関連作品・説明の編集 (#85)
- 完了条件: ログイン無しで、トップから「いまライブで書かれている作品」を見つけて開ける

## Phase 6: 公開準備

- abuse 対策: CSAM Scanning 有効化・WAF / rate limit・hotlink 対策
- 利用規約・プライバシーポリシー (gist scope / secret gist / テイクダウンの明記)
- 監視 (エラー・レート制限消費・R2/D1 使用量)。インフラの数字は Cloudflare の
  ダッシュボード、利用の数字 (ユーザー数・保存の時間帯・ユーザー別容量) は D1 から
  集計する `/admin` と日次スナップショット (`daily_stats`) で見る → **ADR 0025** (#166)
- 完了条件: 一般公開できる状態

## v2 以降 (順不同・未計画)

いいね・コメント・フォロー / チュートリアル / クラス機能 / 有料プラン /
OpenProcessing 書き出し / 外部 embed

有料プランは **ADR 0023** に原則だけ定めてある (何に課金し、何に課金しないか)。当面の
収益経路は GitHub Sponsors のみで、決済基盤の選択は保留。Phase 3 のアセットクォータが
そのまま課金の土台になるので、上限はユーザーごとの設定値として持つ。

## リスクと備え

| リスク | 備え |
|---|---|
| GitHub の裁量による API 制限 | キャッシュ = レプリカ (Phase 2 で最初から)。規約遵守 3 条件を実装レビューの観点にする |
| Gist API の仕様変更 | Gist 依存を gist クライアント層に隔離し、正本の差し替え余地を残す |
| アセットの abuse | Phase 3 の時点で allowlist / クォータを実装し、Phase 6 を待たない |
| canvastage 移植の設計差 (same-origin 前提) | Phase 1 で別オリジン化を最初に済ませ、以降の機能をその上に積む |
