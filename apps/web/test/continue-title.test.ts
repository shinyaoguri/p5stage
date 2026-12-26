/**
 * 凍結した作品から持ち出すときの名前 (ADR 0026)。
 *
 * 上限を超えると保存が 400 で落ちる。持ち出しは「この作品を救う」最後の一手なので、
 * 名前のせいで失敗させない。
 */

import { describe, expect, it } from "vitest";

import { TITLE_MAX_LENGTH } from "../src/lib/sketches/sketch";
import { continuationTitle } from "../src/scripts/sketch/continue-title";

describe("continuationTitle", () => {
  it("元の名前に「(続き)」を足す", () => {
    expect(continuationTitle("波紋", "ja")).toBe("波紋 (続き)");
    expect(continuationTitle("Waves", "en")).toBe("Waves (continued)");
  });

  it("上限ちょうどに収め、削るのは元の名前の側", () => {
    const title = continuationTitle("あ".repeat(TITLE_MAX_LENGTH), "ja");
    expect(title).toHaveLength(TITLE_MAX_LENGTH);
    expect(title.endsWith(" (続き)")).toBe(true);
  });
});
