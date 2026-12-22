/**
 * サムネイルを上げる側 (Phase 4-4、登録式は #891 / ADR 0134)。
 *
 * ここが守るのは 2 つ。保存の着地で自動で撮るのは**作品にサムネイルがまだ無いときだけ**
 * (作者が選んだ 1 枚を保存のたびに上書きしない) で、撮れなかったときは次の保存で撮り直せる
 * こと。作者が撮影モードで撮った 1 枚の登録 (`register`) は、断られた理由を返すこと。
 *
 * もう 1 つ、カメラを使った実行の画面を自動で登録しないこと (#1047)。
 */

import { describe, expect, it, vi } from "vitest";

import type { CapturedThumbnail } from "../src/scripts/preview-host";
import { ThumbnailUploader } from "../src/scripts/sketch/thumbnail-uploader";

const SKETCH_ID = "sketch-1";
const REVISION = "c".repeat(40);
const STORED = `${REVISION}~m1`;
/** その保存が送った中身。撮影の入口へそのまま渡る (#334)。 */
const FILES = { "index.html": "<!doctype html>", "sketch.js": "// saved" };

function png(size = 32): CapturedThumbnail {
  return {
    image: new Blob([new Uint8Array(size)], { type: "image/png" }),
    layout: null,
    media: [],
  };
}

function stored(thumbnail = STORED): Response {
  return Response.json({ status: "stored", thumbnail }, { status: 201 });
}

function setup(
  options: {
    capture?: () => Promise<CapturedThumbnail | null>;
    respond?: () => Response;
  } = {}
) {
  const send = vi.fn(async () => (options.respond ?? (() => stored()))());
  const capture = vi.fn(options.capture ?? (async () => png()));
  const uploader = new ThumbnailUploader({
    capture,
    send: send as unknown as typeof fetch,
  });
  return { uploader, send, capture };
}

describe("ThumbnailUploader.onSaved (最初の 1 枚の自動)", () => {
  it("サムネイルがまだ無ければ、撮れた画像を ?auto=1 で送る", async () => {
    const { uploader, send } = setup();

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      true
    );

    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `/api/sketches/${SKETCH_ID}/thumbnail?rev=${REVISION}&auto=1`
    );
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Content-Type")).toBe("image/png");
    expect(uploader.current).toBe(STORED);
  });

  it("サムネイルが既にあれば撮らない (作者の選んだ 1 枚を上書きしない)", async () => {
    const { uploader, send, capture } = setup();
    uploader.setCurrent(`${REVISION}~old`);

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      false
    );

    expect(capture).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("一度置けたら、2 回目の保存では撮らない", async () => {
    const { uploader, send } = setup();

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);
    await uploader.onSaved(SKETCH_ID, "d".repeat(40), FILES);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("撮影の入口へ、その保存が送った中身を渡す (#334)", async () => {
    const { uploader, capture } = setup();

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(capture).toHaveBeenCalledWith(FILES);
  });

  it("撮ったときの見え方を ?layout= に添える (ADR 0040)", async () => {
    const { uploader, send } = setup({
      capture: async () => ({
        ...png(),
        layout: {
          viewport: { width: 800, height: 600 },
          canvas: { x: 0, y: -4, width: 400, height: 400 },
        },
      }),
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    const [url] = send.mock.calls[0] as unknown as [string];
    expect(url).toBe(
      `/api/sketches/${SKETCH_ID}/thumbnail?rev=${REVISION}&auto=1&layout=800%2C600%2C0%2C-4%2C400%2C400`
    );
  });

  it("撮れなければ何も送らず、次の保存でやり直す", async () => {
    let image: CapturedThumbnail | null = null;
    const { uploader, send } = setup({ capture: async () => image });

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      false
    );
    expect(send).not.toHaveBeenCalled();

    image = png();
    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      true
    );
  });

  it.each([
    ["カメラを使った", ["camera"]],
    ["カメラとマイクを使った", ["camera", "microphone"]],
    ["使った入力が分からない (null)", null],
    ["使った入力が分からない (無い)", undefined],
  ] as const)(
    "%s実行の画像は送らず、使わない版の保存で撮り直す (#1047)",
    async (_label, media) => {
      let captured: CapturedThumbnail = { ...png(), media };
      const { uploader, send } = setup({ capture: async () => captured });

      await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
        false
      );
      expect(send).not.toHaveBeenCalled();
      expect(uploader.current).toBeNull();

      captured = png();
      await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
        true
      );
    }
  );

  it("マイクだけを使った実行の画像は送る (#1047)", async () => {
    const { uploader, send } = setup({
      capture: async () => ({ ...png(), media: ["microphone"] }),
    });

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      true
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("断られたら次の保存でやり直す", async () => {
    const { uploader, send } = setup({
      respond: () => Response.json({ message: "x" }, { status: 409 }),
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);
    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(send).toHaveBeenCalledTimes(2);
    expect(uploader.current).toBeNull();
  });

  it("別のタブで先にできていた (kept) なら、その 1 枚を覚えて false を返す", async () => {
    const { uploader } = setup({
      respond: () =>
        Response.json(
          { status: "kept", thumbnail: `${REVISION}~other` },
          { status: 200 }
        ),
    });

    await expect(uploader.onSaved(SKETCH_ID, REVISION, FILES)).resolves.toBe(
      false
    );
    expect(uploader.current).toBe(`${REVISION}~other`);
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

  it("上限を超える画像は送らない", async () => {
    const { uploader, send } = setup({
      capture: async () => png(512 * 1024 + 1),
    });

    await uploader.onSaved(SKETCH_ID, REVISION, FILES);

    expect(send).not.toHaveBeenCalled();
  });

  it("撮影中に来た次の保存を重ねて走らせない", async () => {
    let release: () => void = () => {};
    const { uploader, send } = setup({
      capture: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return png();
      },
    });

    const first = uploader.onSaved(SKETCH_ID, REVISION, FILES);
    await uploader.onSaved(SKETCH_ID, "d".repeat(40), FILES);
    release();
    await first;

    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("ThumbnailUploader.register (作者の登録)", () => {
  it("今の 1 枚があっても送り、置けた識別子で今の 1 枚を進める", async () => {
    const { uploader, send } = setup({
      respond: () => stored(`${REVISION}~new`),
    });
    uploader.setCurrent(`${REVISION}~old`);

    await expect(
      uploader.register(SKETCH_ID, REVISION, png())
    ).resolves.toEqual({
      ok: true,
      thumbnail: `${REVISION}~new`,
      stored: true,
    });

    const [url] = send.mock.calls[0] as unknown as [string];
    expect(url).toBe(`/api/sketches/${SKETCH_ID}/thumbnail?rev=${REVISION}`);
    expect(uploader.current).toBe(`${REVISION}~new`);
  });

  it("カメラを使った実行の画像でも、作者が選んだ 1 枚は送る (#1047)", async () => {
    const { uploader, send } = setup();

    await expect(
      uploader.register(SKETCH_ID, REVISION, { ...png(), media: ["camera"] })
    ).resolves.toMatchObject({ ok: true, stored: true });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("断られたら、送り先の理由を返す (作者が押した操作なので黙らない)", async () => {
    const { uploader } = setup({
      respond: () =>
        Response.json(
          { error: "stale_revision", message: "配信中の版と一致しません" },
          { status: 409 }
        ),
    });
    uploader.setCurrent(`${REVISION}~old`);

    await expect(
      uploader.register(SKETCH_ID, REVISION, png())
    ).resolves.toEqual({ ok: false, message: "配信中の版と一致しません" });
    expect(uploader.current).toBe(`${REVISION}~old`);
  });

  it("届かなければ、そう言う", async () => {
    const uploader = new ThumbnailUploader({
      capture: async () => png(),
      send: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });

    const result = await uploader.register(SKETCH_ID, REVISION, png());
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain("接続");
  });
});
