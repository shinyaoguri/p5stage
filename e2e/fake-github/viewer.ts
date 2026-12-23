/**
 * 偽 GitHub がログインさせる利用者 (Phase 2-7)。
 *
 * サーバ (`server.ts`) とテスト (`flow.spec.ts`) の両方が見る。作者名は作品ページの
 * 正規 URL (`/@<login>/<id>`) に出るので、片方だけ変えると通しが静かにずれる。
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
 * Gist の API はこの人のトークンを断る。
 */
export const FAKE_SECOND_VIEWER = {
  id: 20250813,
  login: "e2e-second",
  avatarUrl: FAKE_VIEWER.avatarUrl,
} as const;

/** push の利用者の数。Playwright の並列の数 (`--workers`) の上限になる。 */
const PUSH_VIEWER_COUNT = 32;

/**
 * Gist へ後から push する保存 (#1014) で保存する利用者たち。Worker の `GIST_PUSH_USER_IDS` に
 * この人たちの ID だけを載せる (`playwright.config.ts`)。
 *
 * 偽 GitHub はこの人たちの Gist だけを実際の Git のリポジトリで持ち、版をコミットの SHA にして、
 * `<id>.git` への push を受ける (`git-repo.ts`)。ほかの利用者の Gist は今までどおりで、
 * ほかの spec に影響させない。
 *
 * **並列に走るテストどうしで同じ人を使わない** (#1195)。送り手 (作者ごとの DO) は作者ごとに
 * 1 本で、1 つの Gist への push を待たせる間 (`pause`) は同じ人のほかの Gist にも届かない。
 * トークンを断られた印 (#1041) も作者ごとに持つ。同時に走るテストは多くても Playwright の並列の数
 * なので、その枠ごとに 1 人を割り当てる (`gist-push.spec.ts` の `pusher`)。
 */
export const FAKE_PUSH_VIEWERS: readonly FakePushViewer[] = Array.from(
  { length: PUSH_VIEWER_COUNT },
  (_, index) => ({
    id: 20251000 + index,
    login: `e2e-pusher-${index}`,
    avatarUrl: FAKE_VIEWER.avatarUrl,
    token: `gho_e2e_access_token_pusher_${index}`,
  })
);

/** push の利用者 1 人。 */
export interface FakePushViewer {
  readonly id: number;
  readonly login: string;
  readonly avatarUrl: string;
  /** 偽 GitHub がこの人に配るトークン。 */
  readonly token: string;
}

/**
 * 偽 GitHub の、テストだけが叩く Git の口 (#1014)。
 *
 * - `GET <これ>/<gistId>` — Git のリポジトリにある版を新しい順に (`{ history: [{ sha, files }] }`)
 * - `POST <これ>/<gistId>/pause` — その Gist への push を、`resume` まで応答せずに待たせる
 *   (「まだ Gist に届いていない」状態を作る)
 * - `POST <これ>/<gistId>/resume` — 待たせていた push を通す
 * - `POST <これ>/<gistId>/deny` — その Gist の Git の口が、持ち主のトークンも 401 で断る
 *   (連携の取り消し・トークンの失効 — #1041)
 * - `POST <これ>/<gistId>/allow` — 断るのをやめる
 */
export const FAKE_GIT_CONTROL_PATH = "/__e2e/git";

/**
 * 使い捨ての利用者の login の頭 (#290)。`e2e-fresh-<英数字>` の形の login を
 * 偽 GitHub は「初めて来た人」として通す。
 *
 * 目的は**まだ利用規約に同意していない人**を毎回作ること。手元の E2E は D1 を
 * 実行間で持ち越すので (`playwright.config.ts` の `PERSIST_DIR`)、固定の人では
 * 2 回目の実行から同意済みになり、同意の画面を確かめられなくなる。
 */
export const FRESH_LOGIN_PREFIX = "e2e-fresh-";

/** 使い捨ての利用者のトークンの頭。後ろに login の英数字の部分が付く。 */
const FRESH_TOKEN_PREFIX = "gho_e2e_fresh_";

/**
 * 使い捨ての利用者の数値 ID の範囲。種の作者 (424242 など) とも、固定の 2 人
 * (20250812 / 20250813) とも重ならない。
 */
const FRESH_ID_BASE = 1_000_000_000;
const FRESH_ID_SPAN = 1_000_000_000;

const FRESH_SUFFIX = /^[A-Za-z0-9]{1,40}$/;

/** 使い捨ての利用者 1 人。Gist も持てる (作った Gist の持ち主になる)。 */
export interface FreshViewer {
  readonly id: number;
  readonly login: string;
  readonly avatarUrl: string;
  /** 偽 GitHub がこの人に配るトークン。 */
  readonly token: string;
}

/**
 * login の英数字の部分から数値 ID を決める (FNV-1a)。同じ login なら毎回同じ ID になる
 * — 偽 GitHub は実行のたびに立ち上がり直し、利用者を覚えておけないので、
 * login とトークンだけから同じ人を引き直せる形にする。
 */
function freshIdOf(suffix: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < suffix.length; index += 1) {
    hash ^= suffix.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return FRESH_ID_BASE + (hash % FRESH_ID_SPAN);
}

function freshViewerOfSuffix(suffix: string): FreshViewer | null {
  if (!FRESH_SUFFIX.test(suffix)) return null;
  return {
    id: freshIdOf(suffix),
    login: `${FRESH_LOGIN_PREFIX}${suffix}`,
    avatarUrl: FAKE_VIEWER.avatarUrl,
    token: `${FRESH_TOKEN_PREFIX}${suffix}`,
  };
}

/** login (`e2e-fresh-<英数字>`) から使い捨ての利用者を引く。形が違えば null。 */
export function freshViewerByLogin(login: string): FreshViewer | null {
  if (!login.startsWith(FRESH_LOGIN_PREFIX)) return null;
  return freshViewerOfSuffix(login.slice(FRESH_LOGIN_PREFIX.length));
}

/** トークン (`gho_e2e_fresh_<英数字>`) から使い捨ての利用者を引く。形が違えば null。 */
export function freshViewerByToken(token: string): FreshViewer | null {
  if (!token.startsWith(FRESH_TOKEN_PREFIX)) return null;
  return freshViewerOfSuffix(token.slice(FRESH_TOKEN_PREFIX.length));
}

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
 * 公開の親の Gist (`FOREIGN_GIST_ID`) に置いてある `LICENSE` の中身 (#289)。
 *
 * 派生した子の Gist にこの文字列が残っていれば、親の `LICENSE` が子へ移っている
 * (子のライセンスで上書きできていない)。
 */
export const PARENT_LICENSE_MARKER = "E2E_PARENT_LICENSE_MARKER\n";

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
 * なので、配信の再検証がこれを取得すると所有の検査に引っかかる。
 *
 * 偽 GitHub 側の持ち主も `e2e-user` にする。**自分の Gist を自分で書き換えた**
 * のがこの Issue の状況で、他人の Gist の話ではない。
 */
export const BLOCKED_GIST_ID = "e2e10000000000000000000000000009";

/**
 * 偽 GitHub の、テストだけが叩く口 (#702)。`POST <これ>/<gistId>` に
 * `{ sketches: string[] }` (古い順の `sketch.js`) を送ると、その Gist の版の並びの**最古より
 * さらに古い**版として積む。p5stage の台帳に載っていない古い版 (台帳ができる前の版・
 * GitHub で直接書いた版) を持つ Gist を作るのに使う。
 */
export const FAKE_OLDER_REVISIONS_PATH = "/__e2e/older-revisions";

/**
 * 偽 GitHub の、テストだけが叩く口 (#1187)。`POST <これ>/<gistId>` に `{ name, base64 }` を送ると、
 * 作者が Gist を手元に clone してファイルを足した (GitHub で直接編集した) のと同じく、その中身の
 * ファイルを足した新しい版を作る。画像のように、REST では作れない中身を置くのに使う。
 */
export const FAKE_GIST_FILE_PATH = "/__e2e/gist-file";
