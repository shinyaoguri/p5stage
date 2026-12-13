/**
 * E2E が既定のスケッチの p5.js を扱うための定義 (#787)。
 *
 * 正本は `packages/shared/src/defaults.ts` の `P5_VERSION` / `P5_CDN_URL`。ただしあちらは
 * `package.json` を import 属性無しで import するので、Playwright (Node の ESM) からは読めない。
 * ここでは同じ `package.json` を読み直して同じ値を作り、食い違わないことは単体テスト
 * (`e2e/test/p5.test.ts`) が正本と突き合わせて固定する。
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SHARED_PACKAGE_JSON = fileURLToPath(
  new URL("../packages/shared/package.json", import.meta.url)
);

/** 既定のスケッチが読む p5.js の版 (shared の `devDependencies.p5`)。 */
export const P5_VERSION: string = (
  JSON.parse(readFileSync(SHARED_PACKAGE_JSON, "utf8")) as {
    devDependencies: { p5: string };
  }
).devDependencies.p5;

/** 既定のスケッチが読む p5.js の URL。 */
export const P5_CDN_URL = `https://cdn.jsdelivr.net/npm/p5@${P5_VERSION}/lib/p5.min.js`;

/**
 * shared が依存している p5 のディレクトリ。`apps/web/vite/p5-types.ts` の
 * `resolveP5PackageDirectory` と同じく、p5 の持ち主である shared の位置から解決する。
 * p5 の `exports` は `package.json` も `lib/` も出さないので、エントリポイント (`dist/app.js`) から
 * 2 つ上がる。
 */
export function p5PackageDirectory(): string {
  return dirname(dirname(createRequire(SHARED_PACKAGE_JSON).resolve("p5")));
}

/**
 * p5 のパッケージから、CDN が配るのと同じ `lib/p5.min.js` を読む。
 * パッケージの版が `expectedVersion` と違えば止める (古い node_modules のまま回さない)。
 */
export function readP5Script(
  directory: string = p5PackageDirectory(),
  expectedVersion: string = P5_VERSION
): Buffer {
  const { version } = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8")
  ) as { version: string };
  if (version !== expectedVersion) {
    throw new Error(
      `npm の p5 (${version}) が既定のスケッチの版 (${expectedVersion}) と違います。npm ci で揃えてください`
    );
  }
  return readFileSync(join(directory, "lib", "p5.min.js"));
}
