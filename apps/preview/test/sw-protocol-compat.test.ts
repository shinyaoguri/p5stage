/**
 * 本番の更新をまたぐ、ランナーと Service Worker の取り決め (#833 / ADR 0158)。
 *
 * Service Worker は入れ替わると待たずに古い文書も取り込む (`sw.ts` の `skipWaiting` と
 * `clients.claim`)。実行環境の更新の後は、開いたままのランナー (前の版) が新しい Service Worker へ
 * ファイルを渡し、新しい Service Worker が前の版の URL の要求に答える。ここに書いた値は
 * **すでに配ったランナーが使う形**として書き換えない。変えるなら新しい名前を足し、古い名前も
 * 読み続ける。
 */

import { describe, expect, it } from "vitest";

import {
  MESSAGE_TYPES,
  readEntries,
  readFilePath,
} from "../client/src/sw-protocol";

describe("本番の更新をまたぐランナーと Service Worker (#833)", () => {
  it("開いたままのランナーが送るメッセージの種類を、今の Service Worker も同じ名前で受ける", () => {
    expect(MESSAGE_TYPES).toEqual({
      claim: "p5stage-claim",
      put: "p5stage-files-put",
      drop: "p5stage-files-drop",
      request: "p5stage-files-request",
    });
  });

  it("開いたままのランナーが渡すファイル一覧 (中身と、素材の転送先) を読む", () => {
    const sent = [
      [
        "sketch.js",
        { body: "function setup(){}", type: "text/javascript; charset=utf-8" },
      ],
      ["cat.png", { redirect: "https://assets.example/a/abc/cat.png" }],
    ];
    expect(readEntries(sent)).toEqual(
      new Map([
        [
          "sketch.js",
          {
            body: "function setup(){}",
            type: "text/javascript; charset=utf-8",
          },
        ],
        ["cat.png", { redirect: "https://assets.example/a/abc/cat.png" }],
      ])
    );
  });

  it.each([
    ["/runner/files/r-1/7/sketch.js", { key: "r-1/7", name: "sketch.js" }],
    ["/runner/files/r-1/7/lib/a.js", { key: "r-1/7", name: "lib/a.js" }],
    ["/runner/files/r-1/7/%E3%82%B9.js", { key: "r-1/7", name: "ス.js" }],
  ])("開いたままのランナーの文書が引く %s に答えられる", (path, read) => {
    expect(readFilePath(path)).toEqual(read);
  });
});
