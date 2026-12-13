/**
 * E2E が差し替える p5.js の定義 (`e2e/p5.ts`) が、既定のスケッチの正本と食い違わないこと (#787)。
 *
 * `e2e/p5.ts` は Playwright から `defaults.ts` を読めないので同じ値を作り直している。URL が
 * ずれると差し替えが当たらず、外部の名前解決を塞いだ E2E が p5 を待つテストごとにタイムアウトする
 * (原因が数十件に散る)。ずれはここで 1 件として落とす。
 */

import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  P5_CDN_URL as SHARED_P5_CDN_URL,
  P5_VERSION as SHARED_P5_VERSION,
} from "../../packages/shared/src/defaults";
import { P5_CDN_URL, P5_VERSION, readP5Script } from "../p5";

/** `package.json` の版と `lib/p5.min.js` だけを持つ p5 のパッケージを作る。 */
function fakeP5Package(version: string, script: string): string {
  const directory = mkdtempSync(join(tmpdir(), "p5stage-e2e-p5-"));
  writeFileSync(join(directory, "package.json"), JSON.stringify({ version }));
  mkdirSync(join(directory, "lib"));
  writeFileSync(join(directory, "lib", "p5.min.js"), script);
  return directory;
}

describe("E2E が差し替える p5.js", () => {
  it("版と URL は既定のスケッチの正本と同じ", () => {
    expect(P5_VERSION).toBe(SHARED_P5_VERSION);
    expect(P5_CDN_URL).toBe(SHARED_P5_CDN_URL);
  });

  it("インストール済みの p5 から同じ版の本体を読める", () => {
    expect(readP5Script().byteLength).toBeGreaterThan(0);
  });

  it("パッケージの版が既定のスケッチと同じなら本体を返す", () => {
    const directory = fakeP5Package("9.9.9", "/* p5 */");

    expect(readP5Script(directory, "9.9.9").toString()).toBe("/* p5 */");
  });

  it("パッケージの版が既定のスケッチと違えば止める", () => {
    const directory = fakeP5Package("9.9.8", "/* p5 */");

    expect(() => readP5Script(directory, "9.9.9")).toThrow(/9\.9\.8/);
  });
});
