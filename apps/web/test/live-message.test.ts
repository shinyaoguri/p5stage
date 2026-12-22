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
  liveFrameRequest,
  liveRequest,
  parseLiveFrameRequest,
  parseLiveRequest,
  parseStudioShareRequest,
  LIVE_PING,
  LIVE_PONG,
  parseLiveMessage,
  reactionsNotice,
  releaseNotice,
  revisionNotice,
  studioShareRequest,
} from "../src/lib/live/message";
import { parseReactionRequest } from "../src/lib/live/reactions";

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
      studio: false,
      auto: false,
    });
    expect(parseLiveMessage(broadcastNotice(false))).toEqual({
      type: "broadcast",
      live: false,
      viewers: null,
      studio: false,
      auto: false,
    });
  });

  it("ライブ中なら閲覧者の数も読み取れる (0 も数)", () => {
    expect(parseLiveMessage(broadcastNotice(true, 3))).toEqual({
      type: "broadcast",
      live: true,
      viewers: 3,
      studio: false,
      auto: false,
    });
    // 作者のエディタは閲覧者が誰もいない 0 を受け取る。null と取り違えない。
    expect(parseLiveMessage(broadcastNotice(true, 0))).toEqual({
      type: "broadcast",
      live: true,
      viewers: 0,
      studio: false,
      auto: false,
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
    ).toEqual({
      type: "broadcast",
      live: false,
      viewers: null,
      studio: false,
      auto: false,
    });
  });

  it("数が壊れていても、ライブ中かどうかは伝える (数だけ捨てる)", () => {
    for (const viewers of [-1, 1.5, "3", null, Number.MAX_VALUE, true]) {
      expect(
        parseLiveMessage(
          JSON.stringify({ type: "broadcast", live: true, viewers })
        )
      ).toEqual({
        type: "broadcast",
        live: true,
        viewers: null,
        studio: false,
        auto: false,
      });
    }
  });

  it("スタジオの所属者にだけ見せるライブの印を読み書きする (#858)", () => {
    expect(parseLiveMessage(broadcastNotice(true, 2, true))).toEqual({
      type: "broadcast",
      live: true,
      viewers: 2,
      studio: true,
      auto: false,
    });
    // ライブ中でなければ印は付けない・読まない。
    expect(JSON.parse(broadcastNotice(false, null, true))).toEqual({
      type: "broadcast",
      live: false,
    });
    expect(
      parseLiveMessage(
        JSON.stringify({ type: "broadcast", live: false, studio: true })
      )
    ).toEqual({
      type: "broadcast",
      live: false,
      viewers: null,
      studio: false,
      auto: false,
    });
    // 真偽値の true でなければスタジオのライブと読まない。
    expect(
      parseLiveMessage(
        JSON.stringify({ type: "broadcast", live: true, studio: "true" })
      )
    ).toEqual({
      type: "broadcast",
      live: true,
      viewers: null,
      studio: false,
      auto: false,
    });
  });

  it("ライブ中かどうかが真偽値でなければ捨てる", () => {
    // 「無い」「文字列の "false"」をライブ中と読み違えない。
    for (const live of [undefined, "false", "true", 1, 0, null]) {
      expect(
        parseLiveMessage(JSON.stringify({ type: "broadcast", live }))
      ).toBeNull();
    }
  });

  it("公開の段階の知らせを読み取り、形が違えば捨てる (#1182)", () => {
    expect(parseLiveMessage(releaseNotice(true, false))).toEqual({
      type: "release",
      live: true,
      studio: false,
    });
    expect(parseLiveMessage('{"type":"release","live":true}')).toBeNull();
    expect(
      parseLiveMessage('{"type":"release","live":0,"studio":true}')
    ).toBeNull();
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

describe("ライブの選択の要求 (#691 / #858)", () => {
  it("向きを付けて往復できる。向きの無い要求は外へのライブとして読む", () => {
    expect(parseLiveRequest(liveRequest(true))).toEqual({
      on: true,
      scope: "public",
    });
    expect(parseLiveRequest(liveRequest(true, "studio"))).toEqual({
      on: true,
      scope: "studio",
    });
    expect(parseLiveRequest(liveRequest(false, "studio"))).toEqual({
      on: false,
      scope: "studio",
    });
    expect(
      parseLiveRequest(JSON.stringify({ type: "live", on: true }))
    ).toEqual({ on: true, scope: "public" });
  });

  it("知らない向き・形の違う値は捨てる", () => {
    expect(
      parseLiveRequest(JSON.stringify({ type: "live", on: true, scope: "all" }))
    ).toBeNull();
    expect(
      parseLiveRequest(JSON.stringify({ type: "live", on: "true" }))
    ).toBeNull();
    expect(parseLiveRequest("x".repeat(65))).toBeNull();
  });
});

describe("作業中の画像を止める要求 (#919)", () => {
  it("送った形をそのまま読み取れる", () => {
    expect(parseLiveFrameRequest(liveFrameRequest(true))).toBe(true);
    expect(parseLiveFrameRequest(liveFrameRequest(false))).toBe(false);
  });

  it("「この回はスタジオに見せない」と取り違えない", () => {
    expect(parseLiveFrameRequest(studioShareRequest(true))).toBeNull();
    expect(parseStudioShareRequest(liveFrameRequest(true))).toBeNull();
  });

  it.each([
    "{",
    "null",
    '{"type":"liveFrame"}',
    '{"type":"liveFrame","off":1}',
  ])("%s は読まない", (value) => {
    expect(parseLiveFrameRequest(value)).toBeNull();
  });
});

/**
 * 本番の更新をまたぐ形 (#833 / ADR 0158)。
 *
 * ライブの Durable Object と、開いたままの作品ページ・エディタは別々の版で動きうる
 * (更新で DO が先に入れ替わり、画面は読み直すまで前の版のまま)。ここに書いた文字列は
 * **すでに配った画面が送る・読む形**で、書き換えない。形を変えるなら足すだけにし、
 * 古い形を読み続ける (`scope` の無い要求を外へのライブとして読むのと同じ作法)。
 */
describe("本番の更新をまたぐ形 (#833)", () => {
  it.each([
    ['{"type":"live","on":true}', { on: true, scope: "public" }],
    ['{"type":"live","on":false}', { on: false, scope: "public" }],
    [
      '{"type":"live","on":true,"scope":"studio"}',
      { on: true, scope: "studio" },
    ],
  ])("開いたままのエディタが送るライブの選択 %s を読む", (sent, wish) => {
    expect(parseLiveRequest(sent)).toEqual(wish);
  });

  it("開いたままのエディタが送るほかの要求を読む", () => {
    expect(parseStudioShareRequest('{"type":"studioShare","off":true}')).toBe(
      true
    );
    expect(parseLiveFrameRequest('{"type":"liveFrame","off":false}')).toBe(
      false
    );
    expect(parseReactionRequest('{"type":"react","kind":"clap"}')).toBe("clap");
    expect(LIVE_PING).toBe("ping");
  });

  it("今の DO が配る知らせは、開いたままの画面が読む値を同じ名前で持つ", () => {
    // 値が増えるのは構わない (画面は知らない値を読まない)。名前を変える・消すと、
    // 開いたままの画面は知らせを捨て、版にもライブの表示にも追従しなくなる。
    expect(JSON.parse(revisionNotice(REVISION))).toMatchObject({
      type: "revision",
      revision: REVISION,
    });
    expect(JSON.parse(broadcastNotice(true, 3))).toMatchObject({
      type: "broadcast",
      live: true,
      viewers: 3,
    });
    expect(JSON.parse(broadcastNotice(false))).toMatchObject({
      type: "broadcast",
      live: false,
    });
    expect(JSON.parse(broadcastNotice(true, 2, true, true))).toMatchObject({
      type: "broadcast",
      live: true,
      viewers: 2,
      studio: true,
      auto: true,
    });
    expect(JSON.parse(reactionsNotice(true, false))).toMatchObject({
      type: "reactions",
      accepting: true,
      canSend: false,
    });
    expect(LIVE_PONG).toBe("pong");
  });

  it("開いたままの画面が読む知らせの形を、今の読み手も読む", () => {
    expect(
      parseLiveMessage(`{"type":"revision","revision":"${REVISION}"}`)
    ).toEqual({ type: "revision", revision: REVISION });
    expect(
      parseLiveMessage('{"type":"broadcast","live":true,"viewers":3}')
    ).toEqual({
      type: "broadcast",
      live: true,
      viewers: 3,
      studio: false,
      auto: false,
    });
    expect(
      parseLiveMessage('{"type":"reactions","accepting":true,"canSend":true}')
    ).toEqual({ type: "reactions", accepting: true, canSend: true });
  });
});
