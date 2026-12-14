import { describe, expect, it } from "vitest";

import {
  formatThumbnailId,
  formatThumbnailLayout,
  MAX_THUMBNAIL_EDGE,
  MAX_THUMBNAIL_LAYOUT_EDGE,
  parseThumbnailId,
  parseThumbnailLayout,
  readThumbnailLayout,
  thumbnailLayout,
  thumbnailMark,
  thumbnailPath,
  thumbnailSize,
} from "../src/thumbnails";

describe("thumbnailSize", () => {
  it("上限より小さい画像はそのまま (拡大しない)", () => {
    expect(thumbnailSize(400, 300)).toEqual({ width: 400, height: 300 });
  });

  it("横長は幅を上限に合わせ、縦横比を保つ", () => {
    expect(thumbnailSize(2400, 1200)).toEqual({
      width: MAX_THUMBNAIL_EDGE,
      height: MAX_THUMBNAIL_EDGE / 2,
    });
  });

  it("縦長は高さを上限に合わせる", () => {
    expect(thumbnailSize(1200, 2400)).toEqual({
      width: MAX_THUMBNAIL_EDGE / 2,
      height: MAX_THUMBNAIL_EDGE,
    });
  });

  it("正方形は両辺が上限になる", () => {
    expect(thumbnailSize(3000, 3000)).toEqual({
      width: MAX_THUMBNAIL_EDGE,
      height: MAX_THUMBNAIL_EDGE,
    });
  });

  it("極端に細長い画像でも 1px は残す (canvas を作れなくなるため)", () => {
    expect(thumbnailSize(100000, 10)).toEqual({
      width: MAX_THUMBNAIL_EDGE,
      height: 1,
    });
  });

  it("描けない大きさは撮れないものとして扱う", () => {
    expect(thumbnailSize(0, 100)).toBeNull();
    expect(thumbnailSize(100, -1)).toBeNull();
    expect(thumbnailSize(Number.NaN, 100)).toBeNull();
    expect(thumbnailSize(Number.POSITIVE_INFINITY, 100)).toBeNull();
  });
});

describe("thumbnailPath", () => {
  it("鍵は (作品, リビジョン) の組", () => {
    expect(thumbnailPath("abc123", "def456")).toBe("/t/abc123/def456.png");
  });

  it("撮影の印の付いた識別子もそのままファイル名にする (ADR 0134)", () => {
    expect(thumbnailPath("abc123", "def4567~kz1a2b3c00")).toBe(
      "/t/abc123/def4567~kz1a2b3c00.png"
    );
  });
});

describe("サムネイルの識別子 (#891 / ADR 0134)", () => {
  const REV = "0123456789abcdef0123456789abcdef01234567";

  it("format と parse のラウンドトリップで元に戻る", () => {
    const id = formatThumbnailId(REV, "m1x2y3z4ab");
    expect(id).toBe(`${REV}~m1x2y3z4ab`);
    expect(parseThumbnailId(id)).toEqual({ revision: REV, mark: "m1x2y3z4ab" });
  });

  it("印の無い旧形式 (`<revision>`) も読む", () => {
    expect(parseThumbnailId(REV)).toEqual({ revision: REV, mark: null });
    expect(parseThumbnailId("abc1234")).toEqual({
      revision: "abc1234",
      mark: null,
    });
  });

  it("版と印の文字でなければ null", () => {
    expect(parseThumbnailId(null)).toBeNull();
    expect(parseThumbnailId("")).toBeNull();
    expect(parseThumbnailId(`${REV}~`)).toBeNull();
    expect(parseThumbnailId(`${REV}~AB`)).toBeNull();
    expect(parseThumbnailId(`${REV}~a~b`)).toBeNull();
    expect(parseThumbnailId(`${REV}~../x`)).toBeNull();
    expect(parseThumbnailId(`${REV}~${"a".repeat(17)}`)).toBeNull();
    expect(parseThumbnailId("XYZ1234~ab")).toBeNull();
    expect(parseThumbnailId("~ab")).toBeNull();
  });

  it("印は時刻の base36 と乱数の 2 文字で、読める形になる", () => {
    const mark = thumbnailMark(1_765_000_000_000, 0.5);
    expect(mark).toBe(`${(1_765_000_000_000).toString(36)}i0`);
    expect(parseThumbnailId(formatThumbnailId(REV, mark))?.mark).toBe(mark);
  });

  it("乱数の端でも 2 文字に収まる", () => {
    expect(thumbnailMark(0, 0)).toBe("000");
    expect(thumbnailMark(0, 0.9999999)).toBe("0zz");
    expect(thumbnailMark(0, 1)).toBe("0zz");
    expect(thumbnailMark(0, -1)).toBe("000");
  });

  it("同じ時刻でも乱数が違えば印が違う", () => {
    expect(thumbnailMark(1000, 0.1)).not.toBe(thumbnailMark(1000, 0.2));
  });
});

describe("見え方 (ThumbnailLayout — ADR 0040)", () => {
  const measured = {
    viewportWidth: 800,
    viewportHeight: 600,
    x: 8,
    y: 8,
    width: 400,
    height: 400,
  };
  const layout = {
    viewport: { width: 800, height: 600 },
    canvas: { x: 8, y: 8, width: 400, height: 400 },
  };

  it("測った値を整数に丸めて受ける", () => {
    expect(
      thumbnailLayout({ ...measured, x: 7.6, width: 399.5, height: 400.4 })
    ).toEqual({
      viewport: { width: 800, height: 600 },
      canvas: { x: 8, y: 8, width: 400, height: 400 },
    });
  });

  it("左や上へはみ出した canvas (負の位置) も受ける", () => {
    expect(thumbnailLayout({ ...measured, x: -20, y: -1 })?.canvas).toEqual({
      x: -20,
      y: -1,
      width: 400,
      height: 400,
    });
  });

  it("大きさの無い canvas・数でない値・上限を超える桁は null", () => {
    expect(thumbnailLayout({ ...measured, width: 0 })).toBeNull();
    expect(thumbnailLayout({ ...measured, height: 0.4 })).toBeNull();
    expect(thumbnailLayout({ ...measured, viewportWidth: NaN })).toBeNull();
    expect(
      thumbnailLayout({ ...measured, viewportHeight: Infinity })
    ).toBeNull();
    expect(
      thumbnailLayout({
        ...measured,
        viewportWidth: MAX_THUMBNAIL_LAYOUT_EDGE + 1,
      })
    ).toBeNull();
    expect(
      thumbnailLayout({ ...measured, x: -(MAX_THUMBNAIL_LAYOUT_EDGE + 1) })
    ).toBeNull();
    // 上限ちょうどは受ける。
    expect(
      thumbnailLayout({ ...measured, viewportWidth: MAX_THUMBNAIL_LAYOUT_EDGE })
    ).not.toBeNull();
  });

  it("文字列とのラウンドトリップで値が変わらない", () => {
    const text = formatThumbnailLayout(layout);
    expect(text).toBe("800,600,8,8,400,400");
    expect(parseThumbnailLayout(text)).toEqual(layout);
    expect(parseThumbnailLayout("1920,1080,-5,-5,1920,1080")).toEqual({
      viewport: { width: 1920, height: 1080 },
      canvas: { x: -5, y: -5, width: 1920, height: 1080 },
    });
  });

  it("整数 6 つでない文字列は null", () => {
    for (const value of [
      "",
      "800,600,8,8,400",
      "800,600,8,8,400,400,1",
      "800,600,8,8,400,4e2",
      "800,600,8,8,400,+400",
      "800,600,8,8,400,0x10",
      "800,600,8,8,400, 400",
      "800,600,8,8,400,400.0",
      "800,600,8,8,,400",
      "800,600,8,8,400,0",
      "99999999,600,8,8,400,400",
    ]) {
      expect(parseThumbnailLayout(value), value).toBeNull();
    }
    expect(parseThumbnailLayout(null)).toBeNull();
    expect(parseThumbnailLayout(800)).toBeNull();
  });

  it("ランナーから届いたオブジェクトは整数だけを受ける", () => {
    expect(readThumbnailLayout(layout)).toEqual(layout);
    expect(
      readThumbnailLayout({ ...layout, canvas: { ...layout.canvas, x: 0.5 } })
    ).toBeNull();
    expect(
      readThumbnailLayout({
        ...layout,
        viewport: { width: "800", height: 600 },
      })
    ).toBeNull();
    expect(readThumbnailLayout({ viewport: layout.viewport })).toBeNull();
    expect(readThumbnailLayout(null)).toBeNull();
  });
});
