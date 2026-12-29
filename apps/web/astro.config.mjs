// @ts-check
import cloudflare from "@astrojs/cloudflare";
import { defineConfig } from "astro/config";

import { PRE_PAINT_SCRIPTS, cspScriptHash } from "./src/lib/csp/pre-paint.ts";
import { demoBindings } from "./vite/demo-bindings.ts";
import { monacoDompurify } from "./vite/monaco-dompurify.ts";
import { demoSeedId } from "../../scripts/demo-seed-id.ts";
import { p5Types } from "./vite/p5-types.ts";

// デプロイ時に Worker に記録する SHA と同じ値をビルドに固定する (ADR 0125)。
const sha = process.env.GITHUB_SHA;

// 配信時だけの指定では、Astro が既定の本番 binding を生成物に残してしまう (#1146)。
const target = process.env.P5STAGE_TARGET;
if (target !== undefined && !["dev", "beta", "demo"].includes(target)) {
  throw new Error(
    "P5STAGE_TARGET は dev・beta・demo のどれかを指定してください"
  );
}

// ギャラリー・作品ページは D1 のメタデータを引くため既定をオンデマンド描画にし、
// 静的で足りるページ側に `export const prerender = true` を置く。
export default defineConfig({
  adapter: cloudflare({
    ...(target ? { configPath: `./wrangler.${target}.jsonc` } : {}),
    // 画像変換 (Cloudflare Images) は使わない (ADR 0019 の決定 6)。
    // サムネイルはランナーが長辺 1200px の PNG を 1 枚だけ作るので、
    // IMAGES バインディングを要求させない。
    imageService: "passthrough",
  }),
  output: "server",
  // 開発サーバは IPv4 のループバックで待ち受ける (#324)。既定の `localhost` は macOS で
  // `::1` だけに解決され、`127.0.0.1` に届かない。ローカルはアセットを配るオリジンを
  // 同じサーバの `127.0.0.1` に当てる (ADR 0014、`.dev.vars.example`) ので、そちらで
  // 受けられないとサムネイルとアセットが壊れる。ブラウザは `localhost` を IPv4 にも
  // 解決するので、本体の http://localhost:4321 はそのまま開ける。`--host` (全
  // インターフェース) にはしない — 手元の開発サーバを LAN へ開かない。
  server: { host: "127.0.0.1" },
  // 既定でも有効だが、CSRF の一次防御を設定の既定値に委ねない。
  // ただしこれが弾くのは「フォーム系の Content-Type か Content-Type 無し」の要求だけで、
  // `application/json` は素通りする (astro/dist/core/app/origin-check.js)。
  // JSON で叩く API は lib/http/origin-guard.ts が守る (ADR 0008)。
  //
  // 本体のページの CSP (ADR 0075)。ページはすべてオンデマンド描画なので、Astro は
  // 応答ヘッダーで出す。束ねたスクリプトのハッシュは Astro が数え、実行時にしか
  // 決まらない部分 (実行 iframe のオリジン・frame-ancestors・nonce) はミドルウェアが
  // 足す (src/lib/csp/policy.ts)。開発サーバ (`astro dev`) では効かない。
  security: {
    checkOrigin: true,
    csp: {
      directives: [
        "default-src 'self'",
        // スタジオの説明の Markdown は外部の画像と動画を https で載せられる (ADR 0056)。
        // サムネイルとアセットは配信オリジンから来る。
        "img-src 'self' data: blob: https:",
        "media-src 'self' blob: https:",
        "font-src 'self' data:",
        "connect-src 'self'",
        // Monaco の言語サービスは自分のオリジンのワーカー。
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ],
      scriptDirective: {
        resources: ["'self'"],
        // is:inline の先読みは Astro が数えないので、本文と同じ定数から足す。
        hashes: await Promise.all(PRE_PAINT_SCRIPTS.map(cspScriptHash)),
      },
      // Monaco が <style> と style 属性を描画中に差し込むので、スタイルはハッシュで
      // 縛れない。'unsafe-inline' を置くと Astro はスタイルのハッシュを出さない。
      styleDirective: { resources: ["'self'", "'unsafe-inline'"] },
    },
  },
  // セッションは GitHub OAuth を入れる Phase 2 で設計する。
  // それまで SESSION KV バインディングを要求させない。
  session: false,
  vite: {
    define: {
      "import.meta.env.P5STAGE_SHA": JSON.stringify(
        sha && /^[0-9a-f]{40}$/.test(sha) ? sha : null
      ),
      ...(target === "demo" && {
        "import.meta.env.P5STAGE_DEMO_SEED": JSON.stringify(demoSeedId()),
      }),
    },
    // エディタが動的 import する `virtual:p5-types` を作る (Issue #104 / ADR 0021)。
    // Monaco が同梱する DOMPurify は npm の dompurify へ向け直す (Issue #111 / ADR 0024)。
    plugins: [
      p5Types(),
      monacoDompurify(),
      ...(target === "demo" ? [demoBindings()] : []),
    ],
  },
});
