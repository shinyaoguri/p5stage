/**
 * 保存できた版のサムネイルを撮ってアップロードする側 (Phase 4-4)。
 *
 * ここが守るのは「撮れなかったときに何もしない」ことと、「同じ版を二度上げない」こと。
 * 撮影は失敗が普通にあるので、**失敗しても次の保存で撮り直せる**状態が要る。
 */

import { describe, expect, it, vi } from "vitest";

import type { CapturedThumbnail } from "../src/scripts/preview-host";
import { ThumbnailUploader } from "../src/scripts/sketch/thumbnail-uploader";

const SKETCH_ID = "sketch-1";
const REVISION = "c".repeat(40);
/** その保存が送った中身。撮影の入口へそのまま渡る (#334)。 */
const FILES = { "index.html": "<!doctype html>", "sketch.js": "// saved" };

function png(size = 32): CapturedThumbnail {
  return {
    image: new Blob([new Uint8Array(size)], { type: "image/png" }),
    layout: null,
  };
}

function ok(): Response {
  return new Response(null, { status: 201 });
}

describe("ThumbnailUploader", () => {
  it("撮れた画像をその版のエンドポイントへ送る", async () => {
    const send = vi.fn(async () => ok());
    const uploader = new ThumbnailUploader({
      capture: async () => png(),
      send: send as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/sketches/${SKETCH_ID}/thumbnail?rev=${REVISION}`);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Content-Type")).toBe("image/png");
  });

  it("撮影の入口へ、その保存が送った中身を渡す (#334)", async () => {
    // 撮るかどうか (最後に実行した中身と同じか) は撮影の入口 (`PreviewHost.capture`) が
    // 決める。ここは比べる相手を取り違えずに渡す。
    const capture = vi.fn(async () => png());
    const uploader = new ThumbnailUploader({
      capture,
      send: (async () => ok()) as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(capture).toHaveBeenCalledWith(FILES);
  });

  it("撮ったときの見え方を ?layout= に添える (ADR 0040)", async () => {
    const send = vi.fn(async () => ok());
    const uploader = new ThumbnailUploader({
      capture: async () => ({
        ...png(),
        layout: {
          viewport: { width: 800, height: 600 },
          canvas: { x: 0, y: -4, width: 400, height: 400 },
        },
      }),
      send: send as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    const [url] = send.mock.calls[0] as unknown as [string];
    expect(url).toBe(
      `/api/sketches/${SKETCH_ID}/thumbnail?rev=${REVISION}&layout=800%2C600%2C0%2C-4%2C400%2C400`
    );
  });

  it("撮れなければ何も送らない", async () => {
    const send = vi.fn(async () => ok());
    const uploader = new ThumbnailUploader({
      capture: async () => null,
      send: send as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(send).not.toHaveBeenCalled();
  });

  it("上げ終わった版は二度送らない (中身は変わらない)", async () => {
    const send = vi.fn(async () => ok());
    const uploader = new ThumbnailUploader({
      capture: async () => png(),
      send: send as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);
    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("版が進めば撮り直して送る", async () => {
    const send = vi.fn(async () => ok());
    const uploader = new ThumbnailUploader({
      capture: async () => png(),
      send: send as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);
    await uploader.onSaved(SKETCH_ID, "d".repeat(40), FILES);

    expect(send).toHaveBeenCalledTimes(2);
  });

  it("断られた版は次の保存でやり直す", async () => {
    const send = vi.fn(async () => new Response(null, { status: 409 }));
    const uploader = new ThumbnailUploader({
      capture: async () => png(),
      send: send as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);
    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(send).toHaveBeenCalledTimes(2);
  });

  it("送信が落ちても投げない (編集を止めない)", async () => {
    const uploader = new ThumbnailUploader({
      capture: async () => png(),
      send: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      false
    );
  });

  it("置けた・既に置いてあるなら true を返す (動くサムネイルが続けて撮る合図)", async () => {
    const uploader = new ThumbnailUploader({
      capture: async () => png(),
      send: (async () => ok()) as unknown as typeof fetch,
    });

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      true
    );
    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      true
    );
  });

  it("撮れなければ false を返す", async () => {
    const uploader = new ThumbnailUploader({
      capture: async () => null,
      send: (async () => ok()) as unknown as typeof fetch,
    });

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      false
    );
  });

  it("上限を超える画像は送らない", async () => {
    const send = vi.fn(async () => ok());
    const uploader = new ThumbnailUploader({
      capture: async () => png(512 * 1024 + 1),
      send: send as unknown as typeof fetch,
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(send).not.toHaveBeenCalled();
  });

  it("撮影中に来た次の保存を重ねて走らせない", async () => {
    const send = vi.fn(async () => ok());
    let release: () => void = () => {};
    const uploader = new ThumbnailUploader({
      capture: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return png();
      },
      send: send as unknown as typeof fetch,
    });

    const first = uploader.onSaved(SKETCH_ID, REVISION, FILES);
    await uploader.onSaved(SKETCH_ID, "d".repeat(40), FILES);
    release();
    await first;

    expect(send).toHaveBeenCalledTimes(1);
  });
});
