/** ステージで映す作品を作り始めるときに、URL で引き継ぐもの (#1110 / ADR 1110)。 */

import { describe, expect, it } from "vitest";

import { reopenPath, reopenTarget } from "../src/lib/sketches/reopen";
import {
  stageMakeCastQuery,
  stageMakeFromUrl,
  stageMakePath,
  type StageMake,
} from "../src/lib/studios/stage-make";

const STAGE = "11111111-1111-4111-8111-111111111111";
const MAPPING = "22222222-2222-4222-8222-222222222222";
const make: StageMake = {
  stageId: STAGE,
  mapping: MAPPING,
  call: { studioId: "studio0000000001", collectionId: "collection000001" },
};
const searchOf = (path: string) => new URL(path, "https://p5stage.test").search;

describe("ステージで映す作品を作る URL", () => {
  it("ステージ・映し方・応募先を、新しい作品のエディタに渡す", () => {
    const search = searchOf(stageMakePath(make));
    expect(new URLSearchParams(search).has("new")).toBe(true);
    expect(stageMakeFromUrl(search)).toEqual(make);
    const alone = { ...make, mapping: null, call: null };
    expect(stageMakeFromUrl(searchOf(stageMakePath(alone)))).toEqual(alone);
  });

  it("崩れた値は採らない。応募先だけが崩れても、ステージは残す", () => {
    for (const search of ["", "?stage=", "?stage=../x", `?mapping=${MAPPING}`])
      expect(stageMakeFromUrl(search), search).toBeNull();
    expect(
      stageMakeFromUrl(`?stage=${STAGE}&mapping=<b>&call=studio0000000001`)
    ).toEqual({ stageId: STAGE, mapping: null, call: null });
  });

  it("止まった作品を開き直しても残る", () => {
    const search = `${searchOf(stageMakePath(make))}&draft=abc`;
    const back = reopenTarget(searchOf(reopenPath(search)));
    expect(stageMakeFromUrl(searchOf(back))).toEqual(make);
    expect(back).toContain("draft=abc");
  });

  it("Cast には、自分の作品を会場の模型に映す形で渡す", () => {
    const query = new URLSearchParams(
      stageMakeCastQuery(make, "MySketch00000000")
    );
    expect(Object.fromEntries(query)).toEqual({
      stage: STAGE,
      mapping: MAPPING,
      work: "MySketch00000000",
      simulate: "1",
    });
  });
});
