/**
 * 偽 GitHub がログインさせる利用者 (Phase 2-7)。
 *
 * サーバ (`server.ts`) とテスト (`flow.spec.ts`) の両方が見る。作者名は作品ページの
 * 正典 URL (`/@<login>/<id>`) に出るので、片方だけ変えると通しが静かにずれる。
 *
 * `e2e/seed.sql` が置く作者 (424242 / e2e-author) とは**別人**にする。種の作品が
 * 他人のものとして扱われることが、所有者の確認が効いていることの確認にもなる。
 */
export const FAKE_VIEWER = {
  id: 20250812,
  login: "e2e-user",
  /**
   * 1x1 の透明 GIF。
   *
   * 本物は https の URL だが、E2E のブラウザを外へ出さないため data URL にする
   * (偽 GitHub を立てる意味が、画像 1 枚で崩れないように)。
   */
  avatarUrl:
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
} as const;

/**
 * 2 人目のログインする利用者 (#201)。
 *
 * E2E はふつう全部が `FAKE_VIEWER` で並列に走る。**利用者ごとに数える状態**
 * (いいねの頻度の上限など) を使い切るテストを同じ人で走らせると、並行するテストまで
 * 断られる。そういうテストだけがこの人でログインする (`loginAsSecondViewer` —
 * `helpers.ts`)。
 *
 * 偽 GitHub は認可画面への要求に付いた cookie (`FAKE_LOGIN_COOKIE`) でこの人を選ぶ。
 * 本物の「GitHub 側で誰がログインしているか」に当たる。**Gist は持たない** —
 * Gist の口はこの人のトークンを断る。
 */
export const FAKE_SECOND_VIEWER = {
  id: 20250813,
  login: "e2e-second",
  avatarUrl: FAKE_VIEWER.avatarUrl,
} as const;

/**
 * 偽 GitHub の認可画面が「誰でログインさせるか」を読む cookie。値は login。
 *
 * テストのブラウザ文脈が偽 GitHub のオリジンに置く (文脈はテストごとに使い捨てなので
 * ほかのテストへ漏れない)。cookie はポートを区別しないので本体にも届くが、本体は
 * 知らない cookie を読まない。
 */
export const FAKE_LOGIN_COOKIE = "fake_github_login";

/**
 * 種の作品 (`e2e/seed.sql`) の作者。**ログインする人とは別人**。
 *
 * フォーク (Phase 4-3) が相手にするのは他人の Gist なので、偽 GitHub 側にも
 * この人の持ち物としての Gist が要る (自分の Gist は自分で fork できない — #44)。
 * 数値 ID は seed.sql と揃える。
 */
export const FAKE_AUTHOR = {
  id: 424242,
  login: "e2e-author",
} as const;

/** その作者の Gist として偽 GitHub に置く種。`sketches.gist_id` と対応する。 */
export const FOREIGN_GIST_ID = "e2e10000000000000000000000000006";

/**
 * 限定公開の方 (secret gist)。
 *
 * fork は元が secret なら secret になるので、**公開範囲の意図しない昇格は
 * 起きない** (#44)。代わりに気を付けるのは系譜の表示で、限定公開の親の URL を
 * 公開の子に出すと、URL を知らない相手にまで配られる。
 */
export const FOREIGN_UNLISTED_GIST_ID = "e2e10000000000000000000000000007";

/**
 * アセットを使う方。
 *
 * フォークは**他人の blob を自分に計上する**唯一の経路 (ADR 0003)。計上できて
 * いれば、フォーク先はそのまま保存できる (保存経路は自分に計上されていない実体を
 * 参照するマニフェストを断る)。
 */
export const FOREIGN_ASSET_GIST_ID = "e2e10000000000000000000000000008";

/**
 * 作者が gist.github.com で直接壊した Gist (#70)。
 *
 * 中身は `seed-content-assets.json` — **所有者が誰もいない実体** (dot.png の
 * sha256) を `assets.json` が指している。p5stage 側の作品は `e2e-user` のもの
 * なので、配信の再検証がこれを拾うと所有の検査に引っかかる。
 *
 * 偽 GitHub 側の持ち主も `e2e-user` にする。**自分の Gist を自分で書き換えた**
 * のがこの Issue の状況で、他人の Gist の話ではない。
 */
export const BLOCKED_GIST_ID = "e2e10000000000000000000000000009";
