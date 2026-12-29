/// <reference types="astro/client" />

// バインディングと変数の型 (グローバルの `Env`) は wrangler.jsonc から
// `wrangler types` が worker-configuration.d.ts に生成する (tsconfig の include で読み込む)。
// 値には `import { env } from "cloudflare:workers"` で触る。

// p5.js の型定義。実体は vite/p5-types.ts のプラグインがビルド時に作る (ADR 0021)。
declare module "virtual:p5-types" {
  const files: readonly import("../vite/p5-types").P5TypeFile[];
  export default files;
}

declare module "virtual:p5-reference" {
  const rows: readonly import("./scripts/editor/reference-data").ReferenceRow[];
  export default rows;
}

type Runtime = import("@astrojs/cloudflare").Runtime;

declare namespace App {
  // Astro の App.Locals に宣言マージで Cloudflare の実行コンテキストを足す。
  interface Locals extends Runtime {
    /** 画面の言語と、サイトの中のパスの頭に付くもの (#1310)。ミドルウェアがすべての要求で入れる。 */
    locale: import("./lib/i18n/locale").Locale;
    localeBase: string;
    /** 両方の言語を提供している環境か。言語の切り替えと `hreflang` が読む。 */
    bilingual: boolean;
    /** ステージ・スタジオをこの人に見せないか。ナビ・棚・検索が読む (#1137・#1172)。 */
    hideStages?: boolean;
    /** ステージの一覧への入口を出さないか (#1168)。ナビと棚だけが読む。見せない人にも出さない。 */
    hideStageEntrance?: boolean;
    hideStudios?: boolean;
    /** ライブをこの人に見せないか (#1182)。棚・印・作品ページの版が読む。 */
    hideLive?: boolean;
    /** 利用者のコレクションをこの人に見せないか (#1526)。プロフィールのタブが読む。 */
    hideCollections?: boolean;
    /** フォローとお知らせをこの環境で出していないか (#1561)。ヘッダーとプロフィールが読む。 */
    hideNotices?: boolean;
    /** この環境で Cast を提供していないか (#1203)。Cast の顔のページが読む。 */
    castClosed?: boolean;
    /** 閉じた Beta の `/edit` か (#1236)。下書きを取り出す画面が読む。 */
    betaClosed?: boolean;
    /**
     * 研究用の統計の受け口のオリジン (#825 / ADR 0126)。送り先を持つ作品ページだけが入れ、
     * ミドルウェアがそのページの CSP の `connect-src` に足す。
     */
    researchStatsOrigin?: string;
    /**
     * 運営用の Cloudflare Web Analytics を読み込む準備をしたページか (#828 / ADR 0126)。
     * `/` と `/explore` だけが立て、ミドルウェアがそのページの CSP の `script-src` に
     * ビーコンの配信元を、`connect-src` に送信先を足す。
     */
    webAnalytics?: boolean;
    /**
     * 本人のスクリプトを動かせるエディタのページか (#491 / ADR 0075)。`/edit` だけが立て、
     * ミドルウェアがそのページの CSP の `script-src` に `blob:` を足す。
     */
    editorScripts?: boolean;
  }
}
