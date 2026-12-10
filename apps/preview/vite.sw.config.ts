import { resolve } from "node:path";

import { defineConfig } from "vite";

// スケッチのファイルを配る Service Worker のビルド (ADR 0096)。
//
// ランナーと同じビルド (vite.config.ts) に入れると、共有する取り決め (`sw-protocol.ts`) が
// 共通のチャンクへ切り出され、Service Worker から `import` することになる。module の
// Service Worker は Firefox の対応が新しいので、クラシックスクリプトとして登録できるよう
// 単体の IIFE に束ねる。登録する URL と制御範囲が決まっているので、名前は固定。
export default defineConfig({
  root: resolve(import.meta.dirname, "client"),
  build: {
    outDir: resolve(import.meta.dirname, "dist/client/runner"),
    // ランナーのビルドが先に出力したものを消さない。
    emptyOutDir: false,
    target: "esnext",
    copyPublicDir: false,
    lib: {
      entry: resolve(import.meta.dirname, "client/sw.ts"),
      formats: ["iife"],
      name: "p5stageSketchFiles",
      fileName: () => "sw.js",
    },
  },
});
