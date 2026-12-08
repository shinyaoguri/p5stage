/**
 * 保存できた版の動きを撮って上げる側 (動くサムネイル — #268 / ADR 0042)。
 *
 * ここが守るのは「公開作品だけ撮る」「撮れてから一定時間は撮らない」「失敗しても
 * 次の保存で撮り直せる」こと。
 */

import { MOTION_INTERVAL_MS } from "@p5stage/shared";
import { describe, expect, it, vi } from "vitest";

import { MotionUploader } from "../src/scripts/sketch/motion-uploader";

const SKETCH_ID = "sketch-1";
const REV1 = "c".repeat(40);
const REV2 = "d".repeat(40);
/** その保存が送った中身。撮影の入口へそのまま渡る (#334)。 */
const FILES = { "index.html": "<!doctype html>", "sketch.js": "// saved" };

function webm(size = 32): Blob {
  return new Blob([new Uint8Array(size)], { type: "video/webm" });
}

function setup(options: {
  record?: () => Promise<Blob | null>;
  status?: number;
}) {
  let now = 1_000_000;
  const send = vi.fn(
    async () => new Response(null, { status: options.status ?? 201 })
  );
  const record = vi.fn(options.record ?? (async () => webm()));
  const uploader = new MotionUploader({
    record,
    send: send as unknown as typeof fetch,
    now: () => now,
  });
  return {
    uploader,
    send,
    record,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("MotionUploader", () => {
  it("撮れた動画をその版のエンドポイントへ、形式を名乗って送る", async () => {
    const { uploader, send } = setup({});

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      true
    );

    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/sketches/${SKETCH_ID}/motion?rev=${REV1}`);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Content-Type")).toBe("video/webm");
  });

  it("撮影の入口へ、その保存が送った中身を渡す (#334)", async () => {
    // 撮るかどうか (最後に実行した中身と同じか) は撮影の入口 (`PreviewHost.record`) が
    // 決める。ここは比べる相手を取り違えずに渡す。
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

  it("上げられてから間を置くまでは撮らない", async () => {
    const { uploader, record, advance } = setup({});

    await uploader.onSaved(SKETCH_ID, REV1, FILES, true);
    advance(MOTION_INTERVAL_MS - 1);
    await expect(uploader.onSaved(SKETCH_ID, REV2, FILES, true)).resolves.toBe(
      false
    );
    expect(record).toHaveBeenCalledTimes(1);

    advance(1);
    await expect(uploader.onSaved(SKETCH_ID, REV2, FILES, true)).resolves.toBe(
      true
    );
    expect(record).toHaveBeenCalledTimes(2);
  });

  it("撮れなかった・断られたなら、次の保存ですぐ撮り直す", async () => {
    let video: Blob | null = null;
    const { uploader, record } = setup({ record: async () => video });

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      false
    );
    video = webm();
    await expect(uploader.onSaved(SKETCH_ID, REV2, FILES, true)).resolves.toBe(
      true
    );
    expect(record).toHaveBeenCalledTimes(2);

    const rejected = setup({ status: 409 });
    await rejected.uploader.onSaved(SKETCH_ID, REV1, FILES, true);
    await rejected.uploader.onSaved(SKETCH_ID, REV2, FILES, true);
    expect(rejected.record).toHaveBeenCalledTimes(2);
  });

  it("上限を超える動画は送らない", async () => {
    const { uploader, send } = setup({
      record: async () => webm(1024 * 1024 + 1),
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
        return webm();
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
      record: async () => webm(),
      send: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });

    await expect(uploader.onSaved(SKETCH_ID, REV1, FILES, true)).resolves.toBe(
      false
    );
  });
});
