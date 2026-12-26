/**
 * 止まらなくなった作品を開き直す URL (#586)。
 *
 * 待つページは URL から戻り先を決めて自動で移るので、**細工したリンクでよそへ飛ばされない**
 * ことがここの肝。
 */

import { describe, expect, it } from "vitest";

import { generateSketchId } from "../src/lib/sketches/id";
import {
  isReopened,
  reopenPath,
  reopenTarget,
} from "../src/lib/sketches/reopen";
import { REOPEN_PATH } from "../src/lib/sketches/reopen-wait";

const ORIGIN = "https://p5stage.org";
const SKETCH_ID = generateSketchId();
const DRAFT_ID = "0b6f6a6e-2c1d-4b8e-9f00-0123456789ab";

describe("待つページを挟んで、元の作品へ戻る", () => {
  it.each([
    ["保存済みの作品", `?sketch=${SKETCH_ID}`],
    ["保存前の新規", `?draft=${DRAFT_ID}`],
    ["何も指していない", ""],
  ])("%s", (_name, search) => {
    const waiting = new URL(reopenPath(search), ORIGIN);
    expect(waiting.pathname).toBe(REOPEN_PATH);
    expect(reopenTarget(waiting.search)).toBe(`/edit${search}`);
  });

  it("新規の印 (`?new`) は落とす (戻った先で下書きを復元する)", () => {
    expect(reopenPath("?new")).toBe(REOPEN_PATH);
  });
});

describe("戻り先はいつもこのサイトのエディタ", () => {
  it.each([
    "?sketch=https://evil.example/",
    "?sketch=//evil.example",
    "?sketch=../../evil",
    "?draft=//evil.example",
    "?draft=javascript:alert(1)",
    "?to=https://evil.example/&next=//evil.example",
    "?sketch=%0d%0aLocation:evil",
  ])("%s", (search) => {
    expect(reopenTarget(search)).toBe("/edit");
  });
});

describe("待つページから戻ったか", () => {
  it("同じサイトの待つページから来たときだけ true", () => {
    expect(isReopened(`${ORIGIN}${REOPEN_PATH}?draft=a`, ORIGIN)).toBe(true);
    expect(isReopened(`${ORIGIN}/ja${REOPEN_PATH}`, ORIGIN)).toBe(true);
    expect(isReopened(`${ORIGIN}/edit`, ORIGIN)).toBe(false);
    expect(isReopened(`https://evil.example${REOPEN_PATH}`, ORIGIN)).toBe(
      false
    );
    expect(isReopened("", ORIGIN)).toBe(false);
    expect(isReopened("about:blank", ORIGIN)).toBe(false);
  });
});
