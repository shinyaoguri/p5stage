# 0075: 本体のページの CSP は Astro の security.csp で組み、実行時の部分をミドルウェアで足す。最初から強制する

## 状態

採用 (2026-12-10)。決定 6 の見込みは、2026-12-28 の追記 (#491) で形を決めた。#490 で決めた。ADR 0073 の決定 5 (利用者のカスタムより先に本体の CSP を入れる) を実装する。

## 文脈

本体 (p5stage.org) のページには CSP が無かった。付いていたのはアセット配信 (`/a/`・`/t/` の
`default-src 'none'; sandbox`) と preview (`frame-ancestors`) だけ。ADR 0073 で、利用者のカスタム
(エディタの利用者スクリプト #491・プロフィールのテーマ #492) より先に入れると決めた。検証をすり抜けた値や
Markdown の埋め込み (ADR 0056) があっても、外への読み込みと埋め込みを CSP で止めるため。

入れる時点の事情:

- Astro 7 の `security.csp` は、処理して束ねたスクリプトとスタイルのハッシュを自動で数え、**オンデマンド描画の
  ページでは応答ヘッダー**で出す。本体にプリレンダーのページは無いので、全ページがヘッダーになる
- Astro が数えないものがある。`is:inline` のスクリプト (`BaseLayout` の明暗の先読み — ADR 0070、`SketchGrid` の
  タイルの大きさの先読み) と、`<meta>` では効かない `frame-ancestors`
- 実行 iframe とアセット配信のオリジンは実行時の変数 (`PUBLIC_PREVIEW_ORIGIN` / `PUBLIC_ASSETS_ORIGIN`) で、
  E2E は別の値を渡す。ビルド時の設定には書けない
- Monaco は描画中に `<style>` と `style` 属性を差し込む
- 本番の HTML には Cloudflare の JavaScript Detections (Bot 対策) がインラインスクリプトを差し込む。
  Cloudflare は CSP ヘッダーに nonce があれば、それを差し込むスクリプトに付ける
- E2E は `astro build` + `wrangler dev` で動くので、CSP が本番と同じ形で効く (`astro dev` では Astro の CSP は無効)

## 決定

### 1. 土台は Astro の `security.csp`、実行時の部分はミドルウェアが足す

- `astro.config.mjs` の `security.csp` で directive を宣言する: `default-src 'self'` / `img-src 'self' data: blob: https:` /
  `media-src 'self' blob: https:` / `font-src 'self' data:` / `connect-src 'self'` / `worker-src 'self' blob:` /
  `object-src 'none'` / `base-uri 'none'` / `form-action 'self'`。スクリプトは `'self'` と Astro のハッシュ
- ミドルウェア (`src/middleware.ts`) が、Astro の付けたヘッダーを純関数 `finalizeCsp` (`src/lib/csp/policy.ts`) で
  仕上げる。足すのは `frame-src` (実行 iframe のオリジンと、ADR 0056 の動画 2 つ)・`img-src` / `media-src` の
  アセット配信のオリジン (本番は `https:` に含まれるが、http の開発環境と E2E では含まれない)・
  `frame-ancestors 'none'`・nonce (決定 3)
- 当てるのは本体ホストで Astro が CSP を付けた応答 (= ページ) だけ。API の JSON と配信ホストには触らない
- ヘッダーの文字列を後から書き換える形にしたのは、実行時の値の足し方を Astro の内部 (`context.csp` が
  ミドルウェアの時点で効くか) に依存させず、単体テストで固定できるようにするため

### 2. インラインスクリプトはハッシュで許し、本文とハッシュを 1 つの定数から作る

- 先読みの本文は `src/lib/csp/pre-paint.ts` の定数にし、`<script is:inline set:html={...}>` で出す。
  ハッシュは同じ定数から `astro.config.mjs` の `scriptDirective.hashes` へビルド時に入れる
- `define:vars` はやめる。包み方が Astro の内部の出力で、ハッシュを外から合わせられない
- ハッシュをページの描画中 (`Astro.csp.insertScriptHash`) でなくビルド時に置くのは、ページを流しながら描く
  (streaming) とき、描画の途中で足したハッシュがヘッダーに間に合わないため
- 新しく描画前のインラインスクリプトを足すときは、同じファイルの `PRE_PAINT_SCRIPTS` に加える

### 3. nonce は Cloudflare の差し込みのためだけに置く

- `script-src` に応答ごとの nonce (128 bit) を足す。**自分たちのスクリプトには付けない**。HTML に現れないので、
  差し込まれた攻撃のスクリプトがそれを使うことはできない
- HTML が共有キャッシュから配られると、同じ nonce が一定時間ほかの閲覧者にも届く。それでも差し込みの
  手掛かりにはならない — 保存された攻撃の文字列が HTML に入るのは**次に描いたとき**で、そのときは別の nonce になる

### 4. スタイルは `'unsafe-inline'` で許す

- Monaco が描画中にスタイルを差し込むので、ハッシュでは縛れない。`'unsafe-inline'` を置くと Astro は
  スタイルのハッシュを出さない (並べてもブラウザが無視するため)
- スタイルの差し込みは、外への読み込み (`img-src` などで絞る) と組み合わせなければ害が小さい。プロフィールの
  テーマ (ADR 0073 の決定 3) は自由な CSS を許さず値を検証するので、ここを `'unsafe-inline'` にしても前提は崩れない

### 5. Report-Only を挟まず、最初から強制する

- 本番だけにあって E2E に無い差し込みは Cloudflare の JavaScript Detections だけで、決定 3 の nonce で受けられる
- E2E が画面の種類ごとに CSP の違反が 0 件であることを確かめる (`e2e/csp.spec.ts`)。ほかの E2E もすべて
  CSP が効いた状態で動くので、壊れた画面は CI で落ちる
- Report-Only にすると違反を受ける入口 (認証の無い POST) を新しく持つことになるが、それで拾えるのは上の 2 つが
  取りこぼすものだけで、見合わない。戻すときは PR の revert 1 本で済む

### 6. エディタのページを広げるときの見込み (#491)

- 利用者スクリプト (ADR 0073 の決定 2) を動かすときは、エディタのページに限って `script-src` を広げる
  (`blob:` の読み込みなど)。ページごとの違いは `finalizeCsp` に足すか、エディタのページで
  `Astro.csp.insertScriptResource` を使う。決定 2 と同じ理由で、描画の途中で足す値はヘッダーに間に合うかを確かめる
- それまでは、エディタも他のページと同じ規則で動く

## 検討して採らなかった案

- **ミドルウェアだけで CSP を組み、nonce を全スクリプトに付ける。** Astro が束ねる小さいスクリプトのハッシュを
  自前で数え直すことになる。HTML を書き換えて全 `<script>` に nonce を付けると、差し込まれたスクリプトにも
  付いてしまい意味が無い
- **`<meta http-equiv>` で出す。** `frame-ancestors` と Report-Only が効かない。本体はオンデマンド描画なので
  ヘッダーで出せる
- **`'strict-dynamic'`。** Astro は束ねたチャンクのハッシュを import map で配る形になる。今のスクリプトは
  すべて `'self'` から来るので、得るものが無い
- **JavaScript Detections を止めて nonce を置かない。** Bot 対策の設定はゾーンの運用の判断で、CSP の都合で
  変えない。nonce を置くだけで両立できる

## 関係する ADR

- ADR 0007 (実行 iframe を別オリジンのランナーで組む): 矛盾しない — `frame-src` にランナーのオリジンを名指しで
  許す。本体と同じオリジンを `frame-src` に許すのは `'self'` の継ぎ (`default-src`) だけ
- ADR 0011 (閲覧経路から GitHub を外す) / HTML の共有キャッシュ: 矛盾しない — nonce が共有キャッシュで
  使い回されても差し込みの手掛かりにならない理由を決定 3 に書いた
- ADR 0014 (アセットは 3 つ目のオリジンから配る): 矛盾しない — 配信ホストの応答には触らず、本体のページの
  `img-src` / `media-src` に配信オリジンを名指しで足す
- ADR 0040・0042 (カードのホバー再生・動くサムネイル): 矛盾しない — ホバー再生の iframe は `frame-src` の
  ランナーのオリジン、動画は `media-src` の配信オリジンで許す
- ADR 0056 (スタジオの説明の Markdown) の申し送り: 矛盾しない — 申し送りどおり `img-src` / `media-src` の
  `https:` と `frame-src` の動画 2 つを許した
- ADR 0070 (明暗は見る人が選ぶ): 矛盾しない — 描画前の先読みはそのまま残し、本文の出し方だけを
  ハッシュで許せる形に変えた
- ADR 0073 (利用者のカスタムの境界) の決定 5: 矛盾しない — その決定を実装する。エディタを広げる形の見込みは決定 6

## 影響

- 新しく外部のスクリプト・iframe・接続先を使うときは、`astro.config.mjs` の directive か `finalizeCsp` を
  変えないと動かない。E2E の `csp.spec.ts` が違反を拾う
- 描画前に走らせるインラインスクリプトは `src/lib/csp/pre-paint.ts` に置く。`is:inline` をほかの場所に
  直接書くと、本番と E2E で止まる
- `astro dev` では CSP が効かない。CSP に関わる変更は E2E (`npm run test:e2e`) で確かめる (`docs/development.md`)

## 追記 (2026-12-28): `/edit` だけ `script-src` に `blob:` を足し、本人のスクリプトを読む (#491)

決定 6 で見込みだけ書いた、エディタを広げる形を決める。ADR 0073 決定 2 の実装でもある。

### 決めたこと

- 本人のスクリプトは IndexedDB から読み、Blob URL の `<script type="module">` で読み込む。そのために、`/edit` の応答だけ
  `script-src` に `blob:` を足す (ページが `Astro.locals.editorScripts` を立て、ミドルウェアが `finalizeCsp` へ渡す)
- `blob:` の URL を作れるのは、既にスクリプトを動かせる者だけ。HTML に差し込まれた文字列からは使えないので、
  nonce と `'self'` で守っている範囲は変わらない。`'unsafe-inline'` と `'unsafe-eval'` は足さない
- `/edit?safe` (セーフモード) では `blob:` を足さない。ページのコードに誤りがあっても、本人のスクリプトは
  ブラウザが止める
- モジュールとして読むのは、名前をページのスクリプトとぶつけないため。動いたものは取り消せないので、直した分と
  止めた分は読み込み直してから効かせる
- CSS は `document.adoptedStyleSheets` に足す。`style-src` は変えない。ページと Monaco のどのスタイルよりも後に効き、
  `@import` は使えない
- 段階 `editorCustomization` (ADR 1135) は `dev` から始める。提供していない環境では、入口も `blob:` も出ない
- 書き出すファイルには、スクリプトが有効かどうかを載せない。ファイルから読み込んだスクリプトはいつも無効で入り、
  動かすときに警告をもう一度出す

### 残る危険

本人のスクリプトは、本体のオリジンで本人のセッションのまま動く。人から渡されたコードを本人が貼れば、作品の
削除も Gist への書き込みもできる (self-XSS)。ADR 0073 で受け入れた危険で、減らす手立ては、既定で無効・動かす前の
警告・URL や共有からの取り込みを作らないこと。

### 関係する ADR (この追記)

- ADR 0073 (利用者のカスタムの境界): 矛盾しない — 決定 2 をそのまま実装する。欄は 1 つの面にまとめ、入口は右の
  パネルの「表示」に置いた
- ADR 0007 (実行 iframe を別オリジンのランナーで組む): 矛盾しない — 他者のコード (作品) が動く場所は変えない。
  `blob:` で本体に載るのは、本人がこの端末で書いたものだけ
- ADR 1135 (環境ごとの提供の段階): 矛盾しない — 段階を 1 つ足す
