/** サンプルの映像 (#1633) の並びと、塗りの計算・文言がそろっていること。 */
import { describe, expect, it } from "vitest";

import { PATTERN_GLSL } from "../src/components/stages/output-pattern";
import { stageSampleMessages } from "../src/lib/i18n/stage-samples";
import { sampleIndex, STAGE_SAMPLES } from "../src/lib/stages/samples";

describe("STAGE_SAMPLES", () => {
  it("先頭は、番号と色で映る所を見せる止まった柄で、知らない名前もそこに戻る", () => {
    expect(STAGE_SAMPLES[0]).toEqual({ id: "outputs", moves: false });
    expect(sampleIndex("rings")).toBeGreaterThan(0);
    expect(sampleIndex("1")).toBe(0);
  });

  it("最後の 1 つを除く番号ごとに、塗り分けがある", () => {
    const drawn = [...PATTERN_GLSL.matchAll(/if \(uSample == (\d+)\)/g)];
    expect(drawn.map(([, n]) => Number(n)).sort()).toEqual(
      STAGE_SAMPLES.slice(0, -1).map((_, i) => i)
    );
  });

  it("どちらの言語でも、名前が重ならない", () => {
    for (const locale of ["en", "ja"] as const) {
      const t = stageSampleMessages(locale);
      const names = STAGE_SAMPLES.map(({ id }) => t[id]);
      expect(new Set(names).size).toBe(names.length);
    }
  });
});
