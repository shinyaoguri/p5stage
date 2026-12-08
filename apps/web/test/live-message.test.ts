/**
 * 同期配信のメッセージ (Phase 4-2)。
 *
 * 受けた値は**そのまま次の要求の URL に入る** (`/api/sketches/:id/revisions/:rev`)。
 * 送り主は自分たちのサーバだが、境界の作法どおり形を確かめる — ここが緩むと、
 * 通知を装って任意のパスを組ませる抜け道になる。
 */

import { describe, expect, it } from "vitest";

import {
  broadcastNotice,
  LIVE_PONG,
  parseLiveMessage,
  revisionNotice,
} from "../src/lib/live/message";

const REVISION = "e2e1111111111111111111111111111111111111";

describe("parseLiveMessage", () => {
  it("配った形をそのまま読み取れる", () => {
    expect(parseLiveMessage(revisionNotice(REVISION))).toEqual({
      type: "revision",
      revision: REVISION,
    });
  });

  it("生存確認の応答は通知ではない", () => {
    // `setWebSocketAutoResponse` が返す pong も同じ WebSocket に届く。
    expect(parseLiveMessage(LIVE_PONG)).toBeNull();
  });

  it("文字列でない受信は捨てる", () => {
    // WebSocket は ArrayBuffer も運ぶ。
    expect(parseLiveMessage(new ArrayBuffer(8))).toBeNull();
    expect(parseLiveMessage(null)).toBeNull();
    expect(
      parseLiveMessage({ type: "revision", revision: REVISION })
    ).toBeNull();
  });

  it("JSON として読めない受信は捨てる", () => {
    expect(parseLiveMessage("{")).toBeNull();
    expect(parseLiveMessage("")).toBeNull();
  });

  it("知らない種別は捨てる", () => {
    expect(
      parseLiveMessage(JSON.stringify({ type: "run", revision: REVISION }))
    ).toBeNull();
    expect(parseLiveMessage(JSON.stringify({ revision: REVISION }))).toBeNull();
  });

  it("ライブ中かどうかの知らせを読み取れる", () => {
    expect(parseLiveMessage(broadcastNotice(true))).toEqual({
      type: "broadcast",
      live: true,
      viewers: null,
    });
    expect(parseLiveMessage(broadcastNotice(false))).toEqual({
      type: "broadcast",
      live: false,
      viewers: null,
    });
  });

  it("ライブ中なら閲覧者の数も読み取れる (0 も数)", () => {
    expect(parseLiveMessage(broadcastNotice(true, 3))).toEqual({
      type: "broadcast",
      live: true,
      viewers: 3,
    });
    // 作者のエディタは閲覧者が誰もいない 0 を受け取る。null と取り違えない。
    expect(parseLiveMessage(broadcastNotice(true, 0))).toEqual({
      type: "broadcast",
      live: true,
      viewers: 0,
    });
  });

  it("ライブ中でなければ数を載せない (限定公開の作品の閲覧者数を流さない)", () => {
    // 限定公開の作品ページもチャネルには繋ぐ。数を配るのはライブ中だけ。
    expect(JSON.parse(broadcastNotice(false, 5))).toEqual({
      type: "broadcast",
      live: false,
    });
    // 受け取る側も、ライブ中でない知らせの数は読まない。
    expect(
      parseLiveMessage(
        JSON.stringify({ type: "broadcast", live: false, viewers: 5 })
      )
    ).toEqual({ type: "broadcast", live: false, viewers: null });
  });

  it("数が壊れていても、ライブ中かどうかは伝える (数だけ捨てる)", () => {
    for (const viewers of [-1, 1.5, "3", null, Number.MAX_VALUE, true]) {
      expect(
        parseLiveMessage(
          JSON.stringify({ type: "broadcast", live: true, viewers })
        )
      ).toEqual({ type: "broadcast", live: true, viewers: null });
    }
  });

  it("ライブ中かどうかが真偽値でなければ捨てる", () => {
    // 「無い」「文字列の "false"」をライブ中と読み違えない。
    for (const live of [undefined, "false", "true", 1, 0, null]) {
      expect(
        parseLiveMessage(JSON.stringify({ type: "broadcast", live }))
      ).toBeNull();
    }
  });

  it("リビジョンの形が違えば捨てる", () => {
    // ここを通すと `revisions/<なんでも>` を組ませることになる。
    for (const revision of [
      "../../secret",
      "e2e111",
      "E2E1111111111111111111111111111111111111",
      "",
      42,
      null,
    ]) {
      expect(
        parseLiveMessage(JSON.stringify({ type: "revision", revision }))
      ).toBeNull();
    }
  });
});
