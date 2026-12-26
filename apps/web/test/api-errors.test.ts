/**
 * API のエラーの英語 (#1312)。
 *
 * 符号を足して英語を足し忘れると、英語の画面は事情を言わない決まった文になる。ソースに書いた符号を
 * 集めて比べる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { apiErrorInEnglish } from "../src/lib/i18n/api-errors";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** `jsonError(404, "not_found", …)`・`{ status, code: "…" }`・`{ error: "…" }` に書いた符号。 */
function writtenCodes(): Map<string, string> {
  const codes = new Map<string, string>();
  for (const file of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!/^(?:pages\/api|lib)\/.*\.ts$/.test(file)) continue;
    const source = readFileSync(SRC + file, "utf8");
    for (const [, code = ""] of source.matchAll(
      /(?:jsonError\(\s*\d+,\s*|status: \d+,\s*code: |\n\s*(?:\{ )?error: )"([a-z_]+)"/g
    ))
      codes.set(code, file);
  }
  return codes;
}

describe("apiErrorInEnglish", () => {
  it("API の符号すべてに、日本語の混ざらない英語がある", () => {
    const codes = writtenCodes();
    expect(codes.size).toBeGreaterThan(50);
    for (const [code, file] of codes) {
      const text = apiErrorInEnglish(code);
      expect(text, `${code} (${file})`).not.toBeNull();
      expect(text).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
    }
  });

  it("知らない符号は null", () => {
    expect(apiErrorInEnglish("toString")).toBeNull();
    expect(apiErrorInEnglish(undefined)).toBeNull();
  });
});
