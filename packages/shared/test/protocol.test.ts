import { describe, expect, it } from "vitest";

import { LUMA_CELLS } from "../src/luma";
import { MAX_MOTION_BYTES } from "../src/motion";
import { MAX_THUMBNAIL_BYTES } from "../src/thumbnails";

import {
  CHANNEL,
  MAX_POINTER_COORDINATE,
  MIN_RUNNER_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  answersLuma,
  answersPing,
  envelope,
  isSupportedRunnerVersion,
  parseGatedFeatures,
  parseHostMessage,
  parseRunnerMessage,
} from "../src/protocol";
import {
  DEFAULT_TRANSITION_MS,
  MAX_TRANSITION_MS,
  MIN_TRANSITION_MS,
} from "../src/transitions";

const files = { "index.html": "<html></html>" };

describe("parseHostMessage", () => {
  it("run を読み取る", () => {
    expect(parseHostMessage(envelope({ type: "run", gen: 3, files }))).toEqual({
      type: "run",
      gen: 3,
      files,
      assets: {},
      transition: null,
    });
  });

  it("run の relaySave は true のときだけ読み取る (#1296)", () => {
    const parse = (relaySave: unknown) =>
      parseHostMessage(envelope({ type: "run", gen: 1, files, relaySave }));
    expect(parse(true)).toHaveProperty("relaySave", true);
    for (const other of [false, "true", 1, undefined]) {
      expect(parse(other)).not.toHaveProperty("relaySave");
    }
  });

  it("run の演出指定を読み取る", () => {
    expect(
      parseHostMessage(
        envelope({
          type: "run",
          gen: 1,
          files,
          transition: { id: "dissolve", durationMs: 300 },
        })
      )
    ).toEqual({
      type: "run",
      gen: 1,
      files,
      assets: {},
      transition: { id: "dissolve", durationMs: 300 },
    });
  });

  it("演出の長さを扱える範囲に丸める", () => {
    const parse = (durationMs: unknown) =>
      parseHostMessage(
        envelope({
          type: "run",
          gen: 1,
          files,
          transition: { id: "dissolve", durationMs },
        })
      );
    expect(parse(10)).toMatchObject({
      transition: { durationMs: MIN_TRANSITION_MS },
    });
    expect(parse(999_999)).toMatchObject({
      transition: { durationMs: MAX_TRANSITION_MS },
    });
    expect(parse("400")).toMatchObject({
      transition: { durationMs: DEFAULT_TRANSITION_MS },
    });
  });

  it("未知の演出は即時切替として扱い、実行そのものは通す", () => {
    for (const transition of [
      { id: "none", durationMs: 400 },
      { id: "explode", durationMs: 400 },
      { durationMs: 400 },
      "dissolve",
      null,
    ]) {
      expect(
        parseHostMessage(envelope({ type: "run", gen: 1, files, transition }))
      ).toEqual({ type: "run", gen: 1, files, assets: {}, transition: null });
    }
  });

  it("アセットの URL 表を読み取る (ADR 0014)", () => {
    const assets = { "cat.png": "https://assets.example/a/abc/cat.png" };
    expect(
      parseHostMessage(envelope({ type: "run", gen: 1, files, assets }))
    ).toMatchObject({ assets });
  });

  // 表の値はそのまま img.src や fetch の宛先になる。スケッチの中で任意のコードを
  // 走らせる形 (javascript:) や、中身を送り込む形 (data:) を通さない。
  it.each([
    { "a.png": "javascript:alert(1)" },
    { "a.png": "data:text/html,<script>alert(1)</script>" },
    { "a.png": "blob:https://assets.example/1234" },
    { "a.png": "/a/abc/a.png" },
    { "a.png": 1 },
    { "../a.png": "https://assets.example/a/abc/a.png" },
    { "a/b.png": "https://assets.example/a/abc/b.png" },
    [["a.png", "https://assets.example/a/abc/a.png"]],
  ])("URL として受け付けられない表を持つ run を無視する (%j)", (assets) => {
    expect(
      parseHostMessage(envelope({ type: "run", gen: 1, files, assets }))
    ).toBeNull();
  });

  it("stop を読み取る", () => {
    expect(parseHostMessage(envelope({ type: "stop", gen: 0 }))).toEqual({
      type: "stop",
      gen: 0,
    });
  });

  it("封筒に入っていないメッセージを無視する", () => {
    expect(parseHostMessage({ type: "run", gen: 1, files })).toBeNull();
    expect(
      parseHostMessage({ channel: "other", message: { type: "stop", gen: 1 } })
    ).toBeNull();
  });

  it("封筒だけで中身が無いものを無視する", () => {
    expect(parseHostMessage({ channel: CHANNEL })).toBeNull();
    expect(parseHostMessage({ channel: CHANNEL, message: "stop" })).toBeNull();
  });

  it("未知の種別を無視する", () => {
    expect(parseHostMessage(envelope({ type: "eval", gen: 1 }))).toBeNull();
  });

  it("世代番号が非負整数でないものを無視する", () => {
    expect(parseHostMessage(envelope({ type: "stop", gen: -1 }))).toBeNull();
    expect(parseHostMessage(envelope({ type: "stop", gen: 1.5 }))).toBeNull();
    expect(parseHostMessage(envelope({ type: "stop", gen: "1" }))).toBeNull();
  });

  it("record を読み取る (ADR 0042)", () => {
    expect(parseHostMessage(envelope({ type: "record", gen: 3 }))).toEqual({
      type: "record",
      gen: 3,
    });
    expect(parseHostMessage(envelope({ type: "record" }))).toBeNull();
  });

  it("capture を読み取る", () => {
    expect(parseHostMessage(envelope({ type: "capture", gen: 7 }))).toEqual({
      type: "capture",
      gen: 7,
    });
  });

  it("pointer を読み取る (世代は持たない)", () => {
    expect(
      parseHostMessage(envelope({ type: "pointer", x: 12.5, y: 40 }))
    ).toEqual({ type: "pointer", x: 12.5, y: 40 });
  });

  it("画面の外 (負の座標) の pointer も受ける", () => {
    expect(
      parseHostMessage(envelope({ type: "pointer", x: -3, y: -0.5 }))
    ).toEqual({ type: "pointer", x: -3, y: -0.5 });
  });

  it("座標として使えない pointer を無視する", () => {
    for (const bad of [
      { x: Number.NaN, y: 0 },
      { x: 0, y: Number.POSITIVE_INFINITY },
      { x: "1", y: 2 },
      { x: 1 },
      { x: MAX_POINTER_COORDINATE + 1, y: 0 },
      { x: 0, y: -MAX_POINTER_COORDINATE - 1 },
    ]) {
      expect(
        parseHostMessage(envelope({ type: "pointer", ...bad }))
      ).toBeNull();
    }
  });

  it("focus を読み取る (世代は持たない — ADR 0031)", () => {
    expect(parseHostMessage(envelope({ type: "focus" }))).toEqual({
      type: "focus",
    });
  });

  it("ping を読み取る (世代は持たない — #586)。余計な値は落とす", () => {
    expect(parseHostMessage(envelope({ type: "ping" }))).toEqual({
      type: "ping",
    });
    expect(parseHostMessage(envelope({ type: "ping", x: 1 }))).toEqual({
      type: "ping",
    });
    expect(parseRunnerMessage(envelope({ type: "ping" }))).toBeNull();
  });

  it("ファイル構成が不正な run を無視する", () => {
    expect(parseHostMessage(envelope({ type: "run", gen: 1 }))).toBeNull();
    expect(
      parseHostMessage(
        envelope({ type: "run", gen: 1, files: { "a/b.js": "" } })
      )
    ).toBeNull();
  });
});

describe("parseRunnerMessage", () => {
  it("pong を読み取る (#586)。余計な値は落とす", () => {
    expect(parseRunnerMessage(envelope({ type: "pong" }))).toEqual({
      type: "pong",
    });
    expect(parseRunnerMessage(envelope({ type: "pong", x: 1 }))).toEqual({
      type: "pong",
    });
    expect(parseHostMessage(envelope({ type: "pong" }))).toBeNull();
  });

  it("ready を読み取る", () => {
    expect(
      parseRunnerMessage(
        envelope({ type: "ready", protocolVersion: PROTOCOL_VERSION })
      )
    ).toEqual({ type: "ready", protocolVersion: PROTOCOL_VERSION });
  });

  it("shortcut を読み取る (ADR 0031)", () => {
    for (const action of [
      "exit-interact",
      "run",
      "toggle-split",
      "save",
    ] as const) {
      expect(
        parseRunnerMessage(envelope({ type: "shortcut", action }))
      ).toEqual({ type: "shortcut", action });
    }
  });

  it("知らないショートカットは捨てる", () => {
    // 送り主は他者のコードが触れる文書の隣にいる。本体の操作を増やさせない。
    for (const action of ["delete", "", 1, undefined]) {
      expect(
        parseRunnerMessage(envelope({ type: "shortcut", action }))
      ).toBeNull();
    }
  });

  it("activity を読み取る (#505)。余計な値は落とす", () => {
    expect(parseRunnerMessage(envelope({ type: "activity" }))).toEqual({
      type: "activity",
    });
    // 中身を持たない約束。送り主が何を載せても本体へは通さない。
    expect(
      parseRunnerMessage(envelope({ type: "activity", x: 1, html: "<b>" }))
    ).toEqual({ type: "activity" });
  });

  it("封筒に入っていない activity は捨てる", () => {
    expect(parseRunnerMessage({ type: "activity" })).toBeNull();
    expect(
      parseRunnerMessage({ channel: "other", message: { type: "activity" } })
    ).toBeNull();
  });

  it("permission-blocked を読み取る (#627)。知っている機能だけを決まった順に残す", () => {
    expect(
      parseRunnerMessage(
        envelope({
          type: "permission-blocked",
          features: ["microphone", "geolocation", "camera", "camera"],
        })
      )
    ).toEqual({
      type: "permission-blocked",
      features: ["camera", "microphone"],
    });
  });

  it("知っている機能が 1 つも無い permission-blocked は捨てる", () => {
    for (const features of [[], ["geolocation"], "camera", null, undefined]) {
      expect(
        parseRunnerMessage(envelope({ type: "permission-blocked", features }))
      ).toBeNull();
    }
  });

  it("rendered を読み取る", () => {
    expect(parseRunnerMessage(envelope({ type: "rendered", gen: 2 }))).toEqual({
      type: "rendered",
      gen: 2,
    });
  });

  it("console を読み取る", () => {
    expect(
      parseRunnerMessage(
        envelope({
          type: "console",
          level: "warn",
          message: "注意",
          timestamp: 1234,
        })
      )
    ).toEqual({
      type: "console",
      level: "warn",
      message: "注意",
      timestamp: 1234,
    });
  });

  it("未知の出力種別を無視する", () => {
    expect(
      parseRunnerMessage(
        envelope({
          type: "console",
          level: "fatal",
          message: "x",
          timestamp: 0,
        })
      )
    ).toBeNull();
  });

  it("console のエラーの要点を読み、場所だけが壊れていれば場所を外す (#1294)", () => {
    const parse = (error: unknown) =>
      parseRunnerMessage(
        envelope({
          type: "console",
          level: "error",
          message: "full",
          timestamp: 1,
          error,
        } as never)
      );
    const base = {
      type: "console",
      level: "error",
      message: "full",
      timestamp: 1,
    };
    const location = { file: "sketch.js", line: 7, column: 11 };
    expect(parse({ summary: "x", location })).toEqual({
      ...base,
      error: { summary: "x", location },
    });
    for (const broken of [
      null,
      "sketch.js:7",
      { ...location, file: "../x" },
      { ...location, line: 0 },
      { ...location, line: "7" },
      { ...location, column: -1 },
    ]) {
      expect(parse({ summary: "x", location: broken })).toEqual({
        ...base,
        error: { summary: "x", location: null },
      });
    }
    // 要点が読めなければ、ふだんの行として通す。
    for (const broken of [null, "x", {}, { summary: "", location }]) {
      expect(parse(broken)).toEqual(base);
    }
  });

  it("console の欠けた項目を無視する", () => {
    expect(
      parseRunnerMessage(
        envelope({ type: "console", level: "log", message: "x" })
      )
    ).toBeNull();
    expect(
      parseRunnerMessage(
        envelope({ type: "console", level: "log", message: 1, timestamp: 0 })
      )
    ).toBeNull();
  });

  it("thumbnail の PNG を読み取る", () => {
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    expect(
      parseRunnerMessage(
        envelope({ type: "thumbnail", gen: 4, image, reason: null })
      )
    ).toEqual({
      type: "thumbnail",
      gen: 4,
      image,
      reason: null,
      layout: null,
      media: null,
    });
  });

  it("thumbnail に添えた見え方を読み取る (ADR 0040)", () => {
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const layout = {
      viewport: { width: 800, height: 600 },
      canvas: { x: 0, y: 0, width: 400, height: 400 },
    };
    expect(
      parseRunnerMessage(
        envelope({ type: "thumbnail", gen: 4, image, reason: null, layout })
      )
    ).toEqual({
      type: "thumbnail",
      gen: 4,
      image,
      reason: null,
      layout,
      media: null,
    });
  });

  it("thumbnail に添えた、使った入力を読み取る (#1042)", () => {
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const parse = (media: unknown) =>
      parseRunnerMessage(
        envelope({ type: "thumbnail", gen: 4, image, reason: null, media })
      );

    expect(parse([])).toMatchObject({ image, media: [] });
    // 知っている入力だけを、重なりを除いて決まった順に並べ直す。MIDI は画像に写らない。
    expect(
      parse(["microphone", "midi", "camera", "camera", "screen"])
    ).toMatchObject({ image, media: ["camera", "microphone"] });
    // 並びでなければ「分からない」。画像は捨てない (使った入力で残すかを決めるのは本体)。
    expect(parse("camera")).toMatchObject({ image, media: null });
    expect(parse(undefined)).toMatchObject({ image, media: null });
  });

  it("撮れなかった答えの使った入力は読まない", () => {
    expect(
      parseRunnerMessage(
        envelope({
          type: "thumbnail",
          gen: 4,
          image: null,
          reason: "空",
          media: ["camera"],
        })
      )
    ).toMatchObject({ image: null, media: null });
  });

  it("読めない見え方は画像ごと捨てずに null に倒す", () => {
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const parse = (layout: unknown) =>
      parseRunnerMessage(
        envelope({ type: "thumbnail", gen: 4, image, reason: null, layout })
      );

    expect(parse("800,600,0,0,400,400")).toMatchObject({ image, layout: null });
    expect(
      parse({
        viewport: { width: 800.5, height: 600 },
        canvas: { x: 0, y: 0, width: 400, height: 400 },
      })
    ).toMatchObject({ image, layout: null });
    expect(
      parse({
        viewport: { width: 1e9, height: 600 },
        canvas: { x: 0, y: 0, width: 400, height: 400 },
      })
    ).toMatchObject({ image, layout: null });
  });

  it("撮れなかった知らせを理由ごと読み取る", () => {
    expect(
      parseRunnerMessage(
        envelope({
          type: "thumbnail",
          gen: 1,
          image: null,
          reason: "スケッチに canvas がありません",
        })
      )
    ).toEqual({
      type: "thumbnail",
      gen: 1,
      image: null,
      reason: "スケッチに canvas がありません",
      layout: null,
      media: null,
    });
  });

  it("PNG でない中身は「撮れなかった」に倒す", () => {
    const parse = (image: unknown) =>
      parseRunnerMessage(
        envelope({ type: "thumbnail", gen: 1, image, reason: null })
      );

    // 受け取った Blob はそのまま保存のエンドポイントへ送られるので、形式を確かめる。
    expect(parse(new Blob(["x"], { type: "image/svg+xml" }))).toMatchObject({
      image: null,
    });
    expect(parse("data:image/png;base64,xxxx")).toMatchObject({ image: null });
    expect(parse(new Blob([], { type: "image/png" }))).toMatchObject({
      image: null,
    });
  });

  it("上限を超える画像を捨てる", () => {
    const image = new Blob([new Uint8Array(MAX_THUMBNAIL_BYTES + 1)], {
      type: "image/png",
    });
    expect(
      parseRunnerMessage(
        envelope({ type: "thumbnail", gen: 1, image, reason: null })
      )
    ).toMatchObject({ image: null });
  });

  it("motion の動画を読み取る (ADR 0042)", () => {
    for (const type of ["video/mp4", "video/webm"]) {
      const video = new Blob([new Uint8Array([1, 2, 3])], { type });
      expect(
        parseRunnerMessage(
          envelope({ type: "motion", gen: 2, video, reason: null, media: [] })
        )
      ).toEqual({ type: "motion", gen: 2, video, reason: null, media: [] });
    }
  });

  it("motion の使った入力を読み、読めない値と動画の無い答えは「分からない」にする (#1047)", () => {
    const video = new Blob([new Uint8Array([1])], { type: "video/webm" });
    const parse = (fields: object) =>
      parseRunnerMessage(
        envelope({ type: "motion", gen: 2, video, ...fields })
      );

    expect(parse({ media: ["microphone", "camera", "camera"] })).toMatchObject({
      media: ["camera", "microphone"],
    });
    expect(parse({ media: "camera" })).toMatchObject({ media: null });
    expect(parse({})).toMatchObject({ media: null });
    expect(parse({ video: null, media: [] })).toMatchObject({ media: null });
  });

  it("撮れなかった motion を理由ごと読み取る", () => {
    expect(
      parseRunnerMessage(
        envelope({ type: "motion", gen: 2, video: null, reason: "再実行" })
      )
    ).toEqual({
      type: "motion",
      gen: 2,
      video: null,
      reason: "再実行",
      media: null,
    });
  });

  it("約束と違う動画は「撮れなかった」に倒す", () => {
    const parse = (video: unknown) =>
      parseRunnerMessage(envelope({ type: "motion", gen: 2, video }));

    // パラメータ付きの形式は送り手が落とす約束。そのまま Content-Type になるので通さない。
    expect(
      parse(new Blob(["x"], { type: "video/webm;codecs=vp8" }))
    ).toMatchObject({ video: null });
    expect(parse(new Blob(["x"], { type: "video/quicktime" }))).toMatchObject({
      video: null,
    });
    expect(parse(new Blob([], { type: "video/webm" }))).toMatchObject({
      video: null,
    });
    expect(
      parse(
        new Blob([new Uint8Array(MAX_MOTION_BYTES + 1)], { type: "video/webm" })
      )
    ).toMatchObject({ video: null, reason: "動画を受け取れませんでした" });
  });

  it("世代の無い motion は無視する", () => {
    expect(
      parseRunnerMessage(envelope({ type: "motion", video: null }))
    ).toBeNull();
  });

  it("世代の無い thumbnail は無視する", () => {
    expect(
      parseRunnerMessage(
        envelope({ type: "thumbnail", image: null, reason: null })
      )
    ).toBeNull();
  });

  it("本体宛てのメッセージをランナー宛てとして読まない", () => {
    expect(
      parseRunnerMessage(envelope({ type: "run", gen: 1, files }))
    ).toBeNull();
  });
});

describe("isSupportedRunnerVersion", () => {
  it("最低版のランナーを受ける", () => {
    expect(isSupportedRunnerVersion(MIN_RUNNER_PROTOCOL_VERSION)).toBe(true);
  });

  it("本体より新しいランナーを受ける", () => {
    // デプロイはランナーが先に出る。ここで断ると、本体が追いつくまでの間
    // すべてのスケッチが動かなくなる (ADR 0007 の補足)。
    expect(isSupportedRunnerVersion(PROTOCOL_VERSION + 1)).toBe(true);
    expect(isSupportedRunnerVersion(PROTOCOL_VERSION + 99)).toBe(true);
  });

  it("古すぎるランナーを断る", () => {
    expect(isSupportedRunnerVersion(MIN_RUNNER_PROTOCOL_VERSION - 1)).toBe(
      false
    );
    expect(isSupportedRunnerVersion(0)).toBe(false);
  });

  it("整数でない版を断る", () => {
    expect(isSupportedRunnerVersion(2.5)).toBe(false);
    expect(isSupportedRunnerVersion(Number.NaN)).toBe(false);
    expect(isSupportedRunnerVersion(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe("作品の明るさの問い合わせ (#1276)", () => {
  it("尋ねるほうは中身を持たない", () => {
    expect(parseHostMessage(envelope({ type: "luma", x: 1 }))).toEqual({
      type: "luma",
    });
  });

  it("決めた長さのバイト列だけを受け、ほかは読めなかったものとして扱う", () => {
    const luma = new Uint8Array(LUMA_CELLS);
    expect(parseRunnerMessage(envelope({ type: "luma", luma }))).toEqual({
      type: "luma",
      luma,
    });
    for (const broken of [null, undefined, new Uint8Array(3), "x", [1, 2]]) {
      expect(
        parseRunnerMessage(envelope({ type: "luma", luma: broken }))
      ).toEqual({ type: "luma", luma: null });
    }
  });

  it("古いランナーには尋ねない", () => {
    expect(answersLuma(17)).toBe(false);
    expect(answersLuma(PROTOCOL_VERSION)).toBe(true);
  });
});

describe("answersPing", () => {
  it("版 11 から答える (#586)", () => {
    expect(answersPing(11)).toBe(true);
    expect(answersPing(PROTOCOL_VERSION)).toBe(true);
    expect(answersPing(PROTOCOL_VERSION + 1)).toBe(true);
  });

  it("答えない版と、版として読めない値には尋ねない", () => {
    expect(answersPing(10)).toBe(false);
    expect(answersPing(MIN_RUNNER_PROTOCOL_VERSION)).toBe(false);
    expect(answersPing(Number.NaN)).toBe(false);
    expect(answersPing(11.5)).toBe(false);
  });
});

describe("parseGatedFeatures", () => {
  it("配列でなければ null", () => {
    expect(parseGatedFeatures("camera")).toBeNull();
    expect(parseGatedFeatures({ 0: "camera", length: 1 })).toBeNull();
  });

  it("MIDI も読む", () => {
    expect(parseGatedFeatures(["midi"])).toEqual(["midi"]);
  });
});

describe("通信が切れたときに続けられないことの知らせ (#835)", () => {
  const read = (message: object) => parseRunnerMessage(envelope(message));

  it("外部のホストは、ホストの形だけを読む", () => {
    for (const host of ["api.example.com", "localhost:8080", "[::1]:80"]) {
      const message = { type: "external-host", host };
      expect(read(message)).toEqual(message);
    }
    for (const host of ["", "<b>", "a b", "a/b", "a".repeat(254), 1]) {
      expect(read({ type: "external-host", host })).toBeNull();
    }
  });

  it("揃えられなかった素材の数は、1 以上の整数だけを読む", () => {
    const message = { type: "assets-missing", count: 2 };
    expect(read(message)).toEqual(message);
    for (const count of [0, -1, 1.5, "2", undefined]) {
      expect(read({ type: "assets-missing", count })).toBeNull();
    }
  });
});

describe("上演の固定 (#1334)", () => {
  const files = { "index.html": "" };
  const run = (projected: unknown) =>
    parseHostMessage(envelope({ type: "run", gen: 1, files, projected }));

  it("上演の印は true のときだけ読む", () => {
    expect(run(true)).toHaveProperty("projected", true);
    for (const value of [undefined, false, "true", 1]) {
      expect(run(value)).not.toHaveProperty("projected");
    }
  });

  it("効かなかった指定は、知っている名前だけを読む", () => {
    const read = (setting: unknown) =>
      parseRunnerMessage(envelope({ type: "canvas-fixed", setting }));
    expect(read("pixelDensity")).toEqual({
      type: "canvas-fixed",
      setting: "pixelDensity",
    });
    expect(read("<b>")).toBeNull();
    expect(read(undefined)).toBeNull();
  });
});
