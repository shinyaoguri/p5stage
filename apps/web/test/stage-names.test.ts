import { expect, it } from "vitest";
import { polygons } from "../src/components/stages/shapes";
import { stageNames } from "../src/lib/i18n/stage-names";
import { nextPointCode } from "../src/lib/stages/model";
import { newRoom, roomFace, roomSides } from "../src/lib/stages/room";

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;
const size = { w: 1, h: 1, d: 1 };

it("保存する識別子と置いたときの名前は、英語の画面にはどれも英語で出る", () => {
  const en = stageNames("en");
  const { room } = newRoom("部屋2");
  const faces = roomSides.map((side) => roomFace(room, side));
  const shown = [
    en.code(room.code),
    en.code(nextPointCode(new Set(["点1"]))),
    ...faces.flatMap((s) => [en.code(s.code), en.name(s.name)]),
    ...(["box", "prism"] as const).flatMap((kind) =>
      polygons({ kind, params: size }).flatMap(([face]) => [
        en.faceCode("A", face),
        en.faceName(face),
      ])
    ),
  ];
  expect(shown.filter((text) => JAPANESE.test(text))).toEqual([]);
  expect(new Set(faces.map((s) => en.code(s.code))).size).toBe(faces.length);
  expect(shown.slice(0, 4)).toEqual(["Room 2", "P2", "Back 2", "Back wall"]);
});

it("書いた人が付けた名前は、どちらの言語でもそのまま出す", () => {
  for (const locale of ["en", "ja"] as const) {
    expect(stageNames(locale).name("柱の角")).toBe("柱の角");
    expect(stageNames(locale).code("A1")).toBe("A1");
  }
});
