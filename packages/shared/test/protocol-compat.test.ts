/**
 * 本番の更新をまたぐ、本体と実行環境のやり取り (#833 / ADR 0158)。
 *
 * 実行環境 (preview) は本体より先に出る。開いたままの画面は、実行 iframe を後から作る・読み直す
 * とき (一覧のカードの再生・作品ページの委譲の広げ直し) に新しいランナーへ繋がり、
 * 新しい本体の画面は、HTTP キャッシュに残った古いランナーへ繋がりうる。どちらの組み合わせでも
 * 作品が動くよう、ここに書いた値は**すでに配った版が送る形**として書き換えない。メッセージの
 * 意味を変えるなら `MIN_RUNNER_PROTOCOL_VERSION` を上げる (`protocol.ts` の約束)。
 *
 * 値は postMessage の構造化複製を通った後の姿 (封筒に入ったただのオブジェクト)。
 */

import { describe, expect, it } from "vitest";

import {
  CHANNEL,
  MIN_RUNNER_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  isSupportedRunnerVersion,
  parseHostMessage,
  parseRunnerMessage,
} from "../src/protocol";

const files = {
  "index.html": '<script src="sketch.js"></script>',
  "sketch.js": "function setup(){}",
};

/** 構造化複製を通った撮影の画像。 */
const png = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
const webm = new Blob([new Uint8Array([1, 2, 3])], { type: "video/webm" });

/** すでに配った本体が送る指示と、今のランナーがそれをどう読むか。 */
const FROM_OPEN_HOSTS: readonly [string, unknown, unknown][] = [
  [
    "版 1 の実行 (素材の表も演出も無い)",
    { channel: CHANNEL, message: { type: "run", gen: 1, files } },
    { type: "run", gen: 1, files, assets: {}, transition: null },
  ],
  [
    "素材と演出のある実行",
    {
      channel: CHANNEL,
      message: {
        type: "run",
        gen: 7,
        files,
        assets: { "cat.png": "https://assets.example/a/abc/cat.png" },
        transition: { id: "dissolve", durationMs: 400 },
      },
    },
    {
      type: "run",
      gen: 7,
      files,
      assets: { "cat.png": "https://assets.example/a/abc/cat.png" },
      transition: { id: "dissolve", durationMs: 400 },
    },
  ],
  [
    "停止",
    { channel: CHANNEL, message: { type: "stop", gen: 2 } },
    { type: "stop", gen: 2 },
  ],
  [
    "静止画の撮影",
    { channel: CHANNEL, message: { type: "capture", gen: 3 } },
    { type: "capture", gen: 3 },
  ],
  [
    "動くサムネイルの撮影",
    { channel: CHANNEL, message: { type: "record", gen: 4 } },
    { type: "record", gen: 4 },
  ],
  [
    "マウスの位置",
    { channel: CHANNEL, message: { type: "pointer", x: 10.5, y: -2 } },
    { type: "pointer", x: 10.5, y: -2 },
  ],
  [
    "フォーカスを渡す",
    { channel: CHANNEL, message: { type: "focus" } },
    { type: "focus" },
  ],
  [
    "応えるかの問い合わせ",
    { channel: CHANNEL, message: { type: "ping" } },
    { type: "ping" },
  ],
];

/** すでに配ったランナーが送る知らせと、今の本体がそれをどう読むか。 */
const FROM_OPEN_RUNNERS: readonly [string, unknown, unknown][] = [
  [
    "最も古い受け入れる版の名乗り",
    {
      channel: CHANNEL,
      message: { type: "ready", protocolVersion: MIN_RUNNER_PROTOCOL_VERSION },
    },
    { type: "ready", protocolVersion: MIN_RUNNER_PROTOCOL_VERSION },
  ],
  [
    "描けた知らせ",
    { channel: CHANNEL, message: { type: "rendered", gen: 5 } },
    { type: "rendered", gen: 5 },
  ],
  [
    "コンソールの出力",
    {
      channel: CHANNEL,
      message: { type: "console", level: "warn", message: "w", timestamp: 1 },
    },
    { type: "console", level: "warn", message: "w", timestamp: 1 },
  ],
  [
    "撮れなかった静止画 (見え方の無い版 7 より前の形)",
    {
      channel: CHANNEL,
      message: { type: "thumbnail", gen: 3, image: null, reason: "空" },
    },
    {
      type: "thumbnail",
      gen: 3,
      image: null,
      reason: "空",
      layout: null,
      media: null,
    },
  ],
  [
    // 使った入力 (`media`) は版 12 で足した。無い答えは「分からない」に読み、タイムラプスの
    // 静止画には残さない (#1042)。
    "撮れた静止画 (使った入力の無い版 11 までの形)",
    {
      channel: CHANNEL,
      message: { type: "thumbnail", gen: 3, image: png, reason: null },
    },
    {
      type: "thumbnail",
      gen: 3,
      image: png,
      reason: null,
      layout: null,
      media: null,
    },
  ],
  [
    "撮れなかった動画",
    {
      channel: CHANNEL,
      message: { type: "motion", gen: 4, video: null, reason: "短い" },
    },
    { type: "motion", gen: 4, video: null, reason: "短い", media: null },
  ],
  [
    // 使った入力 (`media`) は版 13 で足した。無い答えは「分からない」に読み、自動では
    // 登録しない (#1047)。
    "撮れた動画 (使った入力の無い版 12 までの形)",
    {
      channel: CHANNEL,
      message: { type: "motion", gen: 4, video: webm, reason: null },
    },
    { type: "motion", gen: 4, video: webm, reason: null, media: null },
  ],
  [
    "ショートカット",
    { channel: CHANNEL, message: { type: "shortcut", action: "run" } },
    { type: "shortcut", action: "run" },
  ],
  [
    "手が動いた",
    { channel: CHANNEL, message: { type: "activity" } },
    { type: "activity" },
  ],
  [
    "断られた機能",
    {
      channel: CHANNEL,
      message: { type: "permission-blocked", features: ["camera"] },
    },
    { type: "permission-blocked", features: ["camera"] },
  ],
  ["応答", { channel: CHANNEL, message: { type: "pong" } }, { type: "pong" }],
];

describe("本番の更新をまたぐ本体とランナーのやり取り (#833)", () => {
  it.each(FROM_OPEN_HOSTS)(
    "開いたままの本体が送る「%s」を、今のランナーが同じ意味で読む",
    (_, sent, read) => {
      expect(parseHostMessage(sent)).toEqual(read);
    }
  );

  it.each(FROM_OPEN_RUNNERS)(
    "開いたままのランナーが送る「%s」を、今の本体が同じ意味で読む",
    (_, sent, read) => {
      expect(parseRunnerMessage(sent)).toEqual(read);
    }
  );

  it("知らない種類の知らせは捨てるだけで、新しい種類を足しても古い側は止まらない", () => {
    const later = {
      channel: CHANNEL,
      message: { type: "added-later", gen: 1 },
    };
    expect(parseHostMessage(later)).toBeNull();
    expect(parseRunnerMessage(later)).toBeNull();
  });

  it("今の本体は、受け入れる最も古いランナーから自分より新しいランナーまで動かす", () => {
    expect(isSupportedRunnerVersion(MIN_RUNNER_PROTOCOL_VERSION)).toBe(true);
    expect(isSupportedRunnerVersion(PROTOCOL_VERSION)).toBe(true);
    // ランナーが先に出るので、本体より新しい版を断ると、本体が追いつくまで全作品が止まる。
    expect(isSupportedRunnerVersion(PROTOCOL_VERSION + 1)).toBe(true);
  });
});
