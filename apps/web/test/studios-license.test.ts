/**
 * 作品を出す欄で、スタジオの既定のライセンスについて何を知らせるか (#291 / ADR 0044 の決定 6)。
 *
 * 約束は 3 つ: 既定は勧めるだけで、作者に変えさせはしない / 派生の縛り (決定 4) が既定より
 * 先に立つ — 変えられない作品に「変える」を出さない / 未指定の作品には既定を初期値にして
 * 選ぶよう促す。
 */

import { describe, expect, it } from "vitest";

import { LICENSES } from "../src/lib/sketches/license";
import { studioLicenseAdvice } from "../src/lib/studios/license";

describe("studioLicenseAdvice", () => {
  it("既定が無いスタジオでは何も知らせない", () => {
    expect(studioLicenseAdvice(null, "MIT", LICENSES)).toEqual({
      kind: "none",
    });
    expect(studioLicenseAdvice(null, null, LICENSES)).toEqual({
      kind: "none",
    });
  });

  it("既定と同じなら、揃っていることだけを言う", () => {
    expect(studioLicenseAdvice("CC-BY-4.0", "CC-BY-4.0", LICENSES)).toEqual({
      kind: "matches",
      studio: "CC-BY-4.0",
    });
  });

  it("既定と違い、既定に変えられるなら、変える導線を出す", () => {
    expect(studioLicenseAdvice("CC-BY-4.0", "CC-BY-SA-4.0", LICENSES)).toEqual({
      kind: "differs",
      studio: "CC-BY-4.0",
      sketch: "CC-BY-SA-4.0",
    });
  });

  it("派生の縛りで既定に変えられないなら、その旨だけを言う", () => {
    // SA の親から作った作品は SA に固定 (決定 4)。
    expect(
      studioLicenseAdvice("CC-BY-4.0", "CC-BY-SA-4.0", ["CC-BY-SA-4.0"])
    ).toEqual({ kind: "locked", studio: "CC-BY-4.0", sketch: "CC-BY-SA-4.0" });
  });

  it("未指定の作品には、既定を初期値にして選ばせる", () => {
    expect(studioLicenseAdvice("CC0-1.0", null, LICENSES)).toEqual({
      kind: "unspecified",
      studio: "CC0-1.0",
      options: LICENSES,
      initial: "CC0-1.0",
    });
  });

  it("未指定で既定を選べないなら、選べる先の先頭を初期値にする", () => {
    expect(studioLicenseAdvice("CC-BY-4.0", null, ["CC-BY-NC-SA-4.0"])).toEqual(
      {
        kind: "unspecified",
        studio: "CC-BY-4.0",
        options: ["CC-BY-NC-SA-4.0"],
        initial: "CC-BY-NC-SA-4.0",
      }
    );
  });

  it("未指定に固定された作品 (選べる先が無い) は、変えられないと言う", () => {
    expect(studioLicenseAdvice("CC-BY-4.0", null, [])).toEqual({
      kind: "locked",
      studio: "CC-BY-4.0",
      sketch: null,
    });
  });
});
