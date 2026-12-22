/**
 * 動きを上げる側 (動くサムネイル — #268 / ADR 0042、登録式は #891 / ADR 0134)。
 *
 * ここが守るのは、保存の着地で自動で撮るのは「公開作品で動画がまだ無いときだけ」で、
 * 撮れなかったときは次の機会に撮り直せること。作者が長押しで撮った動きの登録 (`register`) は
 * 公開範囲を問わず、断られた理由を返すこと。カメラを使った実行は自動で登録しないこと (#1047)。
 */

import { describe, expect, it, vi } from "vitest";

import type { CapturedMotion } from "../src/scripts/preview-host";
import { MotionUploader } from "../src/scripts/sketch/motion-uploader";

const SKETCH_ID = "sketch-1";
const REV1 = "c".repeat(40);
const REV2 = "d".repeat(40);
/** その保存が送った中身。撮影の入口へそのまま渡る (#334)。 */
const FILES = { "index.html": "<!doctype html>", "sketch.js": "// saved" };

function webm(size = 32): Blob {
  return new Blob([new Uint8Array(size)], { type: "video/webm" });
}

/** 撮れた動き。既定は何の入力も使っていない実行。 */
function motion(
  size?: number,
  media: CapturedMotion["media"] = []
): CapturedMotion {
  return { video: webm(size), media };
}

function setup(options: {
  record?: () => Promise<CapturedMotion | null>;
  status?: number;
}) {
  const send = vi.fn(async () =>
    Response.json(
      options.status === undefined || options.status < 300
        ? { status: "stored", motion: `${REV1}~m1.webm` }
        : { message: "断った" },
      { status: options.status ?? 201 }
    )
  );
  const record = vi.fn(options.record ?? (async () => motion()));
  const uploader = new MotionUploader({
    record,
    send: send as unknown as typeof fetch,
  });
  return { uploader, send, record };
}

describe("MotionUploader.onSaved (最初の 1 本の自動)", () => {
  it("撮れた動画をその版のエンドポイントへ、?auto=1 と形式を名乗って送る", async () => {
    const { uploader, send } = setup({});

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      true
    );

    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/sketches/${SKETCH_ID}/motion?rev=${REV1}&auto=1`);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Content-Type")).toBe("video/webm");
    expect(uploader.present).toBe(true);
  });

  it("撮影の入口へ、その保存が送った中身を渡す (#334)", async () => {
    const { uploader, record } = setup({});

    await uploader.onSaved(SKETCH_ID, REV1, FILES, true);

    expect(record).toHaveBeenCalledWith(FILES);
  });

  it("公開作品でなければ撮らない", async () => {
    const { uploader, record, send } = setup({});

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, false)).resolves.toBe(
      false
    );
    expect(record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("動画が既にあれば撮らない (作者の選んだ動きを上書きしない)", async () => {
    const { uploader, record } = setup({});
    uploader.setPresent(true);

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      false
    );
    expect(record).not.toHaveBeenCalled();
  });

  it("一度置けたら、次の保存では撮らない", async () => {
    const { uploader, record } = setup({});

    await uploader.onSaved(SKETCH_ID, REV1, FILES, true);
    await expect(uploader.onSaved(SKETCH_ID, REV2, FILES, true)).resolves.toBe(
      false
    );
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("撮れなかった・断られたなら、次の機会に撮り直す", async () => {
    let video: CapturedMotion | null = null;
    const { uploader, record } = setup({ record: async () => video });

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      false
    );
    video = motion();
    await expect(uploader.onSaved(SKETCH_ID, REV2, FILES, true)).resolves.toBe(
      true
    );
    expect(record).toHaveBeenCalledTimes(2);

    const rejected = setup({ status: 409 });
    await rejected.uploader.onSaved(SKETCH_ID, REV1, FILES, true);
    await rejected.uploader.onSaved(SKETCH_ID, REV2, FILES, true);
    expect(rejected.record).toHaveBeenCalledTimes(2);
    expect(rejected.uploader.present).toBe(false);
  });

  it.each([
    ["カメラを使った", ["camera"]],
    ["カメラとマイクを使った", ["camera", "microphone"]],
    ["使った入力が分からない", null],
  ] as const)("%s実行の動画は送らない (#1047)", async (_label, media) => {
    const { uploader, send } = setup({
      record: async () => motion(undefined, media),
    });

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      false
    );
    expect(send).not.toHaveBeenCalled();
    expect(uploader.present).toBe(false);
  });

  it("マイクだけを使った実行の動画は送る (#1047)", async () => {
    const { uploader, send } = setup({
      record: async () => motion(undefined, ["microphone"]),
    });

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      true
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("上限を超える動画は送らない", async () => {
    const { uploader, send } = setup({
      record: async () => motion(1024 * 1024 + 1),
    });

    await uploader.onSaved(SKETCH_ID, REV1, FILES, true);
    expect(send).not.toHaveBeenCalled();
  });

  it("撮影中に来た次の保存を重ねて走らせない", async () => {
    let release: () => void = () => {};
    const { uploader, record } = setup({
      record: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return motion();
      },
    });

    const first = uploader.onSaved(SKETCH_ID, REV1, FILES, true);
    await expect(uploader.onSaved(SKETCH_ID, REV2, FILES, true)).resolves.toBe(
      false
    );
    release();
    await first;
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("送信が落ちても投げない (編集を止めない)", async () => {
    const uploader = new MotionUploader({
      record: async () => motion(),
      send: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      false
    );
  });
});

describe("MotionUploader.register (作者の登録)", () => {
  it("動画が既にあっても送る (?auto は付けない)", async () => {
    const { uploader, send } = setup({});
    uploader.setPresent(true);

    await expect(uploader.register(SKETCH_ID, REV1, webm())).resolves.toEqual({
      ok: true,
      thumbnail: `${REV1}~m1.webm`,
      stored: true,
    });
    const [url] = send.mock.calls[0] as unknown as [string];
    expect(url).toBe(`/api/sketches/${SKETCH_ID}/motion?rev=${REV1}`);
  });

  it("断られたら理由を返す", async () => {
    const { uploader } = setup({ status: 409 });

    await expect(uploader.register(SKETCH_ID, REV1, webm())).resolves.toEqual({
      ok: false,
      message: "断った",
    });
  });
});
