/** 上演の環境チェック (#1334)。測った値から、どの知らせがどの強さで出るか。 */

import { describe, expect, it } from "vitest";

import { castMessages } from "../src/lib/i18n/cast";
import {
  isChromium,
  outputChecks,
  performanceChecks,
  type OutputView,
} from "../src/scripts/cast/environment-check";

const t = castMessages("ja");
const HD = { width: 1920, height: 1080 };
const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

const view = (change: Partial<OutputView> = {}): OutputView => ({
  size: HD,
  scale: 1,
  fullscreen: true,
  ...change,
});
const levels = (checks: readonly { level: string }[]) =>
  checks.map(({ level }) => level);

describe("ブラウザ", () => {
  it.each([
    ["Chrome", CHROME, true],
    ["Edge", `${CHROME} Edg/159.0.0.0`, true],
    ["Headless", CHROME.replace("Chrome/", "HeadlessChrome/"), true],
    ["Firefox", "Mozilla/5.0 (X11; Linux) Gecko/20100101 Firefox/150.0", false],
    [
      "Safari",
      "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
      false,
    ],
    [
      "iOS の Chrome (中身は WebKit)",
      "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0 Mobile Safari/604.1",
      false,
    ],
  ])("%s", (_name, userAgent, expected) => {
    expect(isChromium(userAgent)).toBe(expected);
  });
});

describe("出力ごと", () => {
  it("開いていなければ何も出さない", () => {
    expect(outputChecks(HD, null, null, t)).toEqual([]);
  });

  it("プロジェクタの解像度と同じ画素で映っていれば警告しない", () => {
    const checks = outputChecks(HD, view(), { fps: 60, content: HD }, t);
    expect(levels(checks)).toEqual(["ok", "ok"]);
    expect(checks[1]!.text).toBe("60 fps");
  });

  it("全画面でないときと、画面の解像度が違うときを言い分ける", () => {
    const size = { width: 1280, height: 720 };
    const [small] = outputChecks(
      HD,
      view({ size, fullscreen: false }),
      null,
      t
    );
    expect(small).toEqual({
      level: "warn",
      text: "全画面ではありません (1280×720)。窓をダブルクリックしてください",
    });
    const [other] = outputChecks(HD, view({ size }), null, t);
    expect(other!.level).toBe("warn");
    expect(other!.text).toContain("画面は 1280×720");
  });

  it("画面の拡大率は、画素が合っていても知らせる", () => {
    const checks = outputChecks(HD, view({ scale: 1.5 }), null, t);
    expect(levels(checks)).toEqual(["ok", "note"]);
    expect(checks[1]!.text).toContain("150%");
  });

  it.each([
    [30, "ok"],
    [24, "warn"],
    [0, "warn"],
  ])("%d fps は %s", (fps, level) => {
    const checks = outputChecks(HD, view(), { fps, content: HD }, t);
    expect(checks.at(-1)!.level).toBe(level);
  });
});

describe("作品", () => {
  const facts = {
    userAgent: CHROME,
    content: HD,
    canvas: HD,
    fit: "contain",
    fixed: new Set<never>(),
    externalHosts: new Set<string>(),
    missingAssets: 0,
  } as const;

  it("仮想キャンバスと同じ大きさなら、ブラウザの行だけ", () => {
    expect(levels(performanceChecks(facts, t))).toEqual(["ok"]);
    expect(levels(performanceChecks({ ...facts, content: null }, t))).toEqual([
      "ok",
    ]);
  });

  it("揃わなかった素材は警告し、外部との通信は知らせる (#835)", () => {
    const checks = performanceChecks(
      {
        ...facts,
        externalHosts: new Set(["a.example", "b.example"]),
        missingAssets: 2,
      },
      t
    );
    expect(levels(checks)).toEqual(["ok", "warn", "note"]);
    expect(checks[1]!.text).toContain("素材 2 件");
    expect(checks[2]!.text).toContain("a.example, b.example");
  });

  it("大きさの違いと効かなかった指定は、警告ではなく知らせる", () => {
    const checks = performanceChecks(
      {
        ...facts,
        content: { width: 400, height: 400 },
        fit: "cover",
        fixed: new Set(["pixelDensity", "preserveDrawingBuffer"] as const),
      },
      t
    );
    expect(levels(checks)).toEqual(["ok", "note", "note", "note"]);
    expect(checks[1]!.text).toContain("作品 400×400 で、1920×1080 を埋めて");
  });
});
