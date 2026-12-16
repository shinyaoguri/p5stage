/**
 * 作業中だけの画像 (#919 / ADR 0144) の決まり: 今の回・見せる相手・受け取りの判断・期限・
 * 置き場の読み方と掃除。実際の API と Durable Object を通した確かめは `live-frame-api.test.ts`。
 */

import { describe, expect, it, vi } from "vitest";

import {
  formatLiveFrameMeta,
  isLiveFrameCurrent,
  isLiveFrameRejection,
  LIVE_FRAME_CAPTURE_INTERVAL_MS,
  LIVE_FRAME_REFRESH_MS,
  LIVE_FRAME_TTL_MS,
  liveFrameKey,
  liveFrameMeta,
  liveFramePath,
  liveFrameSession,
  planLiveFrameUpload,
  readLiveFrameMeta,
  seesLiveFrame,
  type LiveFrameSubject,
} from "../src/lib/live/live-frame";
import {
  findLiveFrames,
  LIVE_FRAME_SWEEP_PAGES,
  sweepLiveFrames,
} from "../src/lib/live/live-frame-store";
import { NO_STUDIO_TIE } from "../src/lib/studios/live-tie";

const NOW = 1_700_000_000_000;
const REV = "a".repeat(40);

/** 公開のライブ中の作品。 */
const PUBLIC_LIVE: LiveFrameSubject & { ownerId: number; id: string } = {
  id: "sketch",
  ownerId: 7,
  visibility: "public",
  currentRevision: REV,
  gistDeletedAt: null,
  liveSince: 100,
  studioLiveSince: null,
  studioLiveAuto: false,
  listingHold: null,
  moderationHold: null,
};
/** 作者が選んだスタジオのライブ中の限定公開の作品。 */
const STUDIO_LIVE = {
  ...PUBLIC_LIVE,
  visibility: "unlisted" as const,
  liveSince: null,
  studioLiveSince: 200,
};
/** 「作業中を見せ合う」で自動で立った回。 */
const AUTO_LIVE = { ...STUDIO_LIVE, studioLiveAuto: true };

const TIED = { tied: true, shared: false };
const SHARED = { tied: true, shared: true };

describe("今の作業の回", () => {
  it("公開・選んだスタジオ・自動のどれかを、始まった時刻と一緒に名札にする", () => {
    expect(liveFrameSession(PUBLIC_LIVE)).toEqual({
      key: "public:100",
      auto: false,
    });
    expect(liveFrameSession(STUDIO_LIVE)).toEqual({
      key: "studio:200",
      auto: false,
    });
    expect(liveFrameSession(AUTO_LIVE)).toEqual({
      key: "auto:200",
      auto: true,
    });
  });

  it.each([
    ["作業中でない", { ...PUBLIC_LIVE, liveSince: null }],
    ["凍結した (公開)", { ...PUBLIC_LIVE, gistDeletedAt: 1 }],
    ["凍結した (自動)", { ...AUTO_LIVE, gistDeletedAt: 1 }],
    ["保存していない", { ...PUBLIC_LIVE, currentRevision: null }],
    ["雛形のまま", { ...AUTO_LIVE, listingHold: "template" as never }],
    ["運営の処分", { ...PUBLIC_LIVE, moderationHold: "hidden" as never }],
    [
      "公開へ変えた (選んだスタジオの回)",
      { ...STUDIO_LIVE, visibility: "public" as const },
    ],
    [
      "限定公開へ変えた (公開の回)",
      { ...PUBLIC_LIVE, visibility: "unlisted" as const },
    ],
  ])("%s 作品には回が無い", (_label, subject) => {
    expect(liveFrameSession(subject)).toBeNull();
  });
});

describe("見せる相手", () => {
  it.each([
    // 回, 結び付きなし, 結び付いた所属者, 見せ合うコレクションで結び付いた所属者
    ["公開のライブ", PUBLIC_LIVE, false, true, true],
    ["選んだスタジオのライブ", STUDIO_LIVE, false, true, true],
    ["自動の回", AUTO_LIVE, false, false, true],
  ])("%s", (_label, subject, none, tied, shared) => {
    const session = liveFrameSession(subject);
    if (session === null) throw new Error("回がありません");
    expect(seesLiveFrame(session, NO_STUDIO_TIE)).toBe(none);
    expect(seesLiveFrame(session, TIED)).toBe(tied);
    expect(seesLiveFrame(session, SHARED)).toBe(shared);
  });
});

describe("受け取ってよいか", () => {
  const plan = (
    sketch: typeof PUBLIC_LIVE,
    options: { user?: number; tie?: typeof TIED; rev?: string | null } = {}
  ) =>
    planLiveFrameUpload(
      sketch,
      options.user ?? 7,
      options.tie ?? TIED,
      options.rev === undefined ? REV : options.rev
    );

  it("作者が今の版を撮った、作業中の作品なら受け取る", () => {
    expect(plan(PUBLIC_LIVE)).toEqual({ key: "public:100", auto: false });
    expect(plan(AUTO_LIVE, { tie: SHARED })).toEqual({
      key: "auto:200",
      auto: true,
    });
  });

  it.each([
    ["他人の作品", plan(PUBLIC_LIVE, { user: 8 }), 404, "not_found"],
    [
      "作業中でない",
      plan({ ...PUBLIC_LIVE, liveSince: null }),
      409,
      "not_live",
    ],
    [
      "見せる相手のいない公開のライブ",
      plan(PUBLIC_LIVE, { tie: NO_STUDIO_TIE }),
      409,
      "not_live",
    ],
    ["見せ合わない結び付きの自動の回", plan(AUTO_LIVE), 409, "not_live"],
    [
      "古い版",
      plan(PUBLIC_LIVE, { rev: "b".repeat(40) }),
      409,
      "stale_revision",
    ],
    [
      "版の名乗りが無い",
      plan(PUBLIC_LIVE, { rev: null }),
      409,
      "stale_revision",
    ],
  ])("%s は断る", (_label, result, status, code) => {
    expect(isLiveFrameRejection(result)).toBe(true);
    expect(result).toMatchObject({ status, code });
  });
});

describe("添える値と期限", () => {
  const session = { key: "public:100", auto: false };
  const meta = liveFrameMeta(REV, session, NOW);

  it("文字列に直して読み戻せる", () => {
    expect(readLiveFrameMeta(formatLiveFrameMeta(meta))).toEqual(meta);
  });

  it.each([
    ["無い", undefined],
    ["空", {}],
    ["時刻が数でない", { ...formatLiveFrameMeta(meta), expiresAt: "soon" }],
    ["回が空", { ...formatLiveFrameMeta(meta), session: "" }],
  ])("%s 値は読まない", (_label, value) => {
    expect(readLiveFrameMeta(value)).toBeNull();
  });

  it("期限の直前までは出し、ちょうどで出さなくなる", () => {
    const end = NOW + LIVE_FRAME_TTL_MS;
    expect(isLiveFrameCurrent(meta, session, end - 1)).toBe(true);
    expect(isLiveFrameCurrent(meta, session, end)).toBe(false);
  });

  it("前の回の画像・見せ方の違う回の画像は出さない", () => {
    for (const key of ["public:101", "studio:100", "auto:100"]) {
      expect(isLiveFrameCurrent(meta, { key, auto: false }, NOW)).toBe(false);
    }
  });

  it("撮る間隔は引き直す間隔より短い (引き直すたびに新しい画像がありうる)", () => {
    expect(LIVE_FRAME_CAPTURE_INTERVAL_MS).toBeLessThan(LIVE_FRAME_REFRESH_MS);
  });

  it("登録サムネイルと別の置き場・別の URL にする", () => {
    expect(liveFrameKey("sketch")).toBe("live-frames/sketch");
    expect(liveFramePath("sketch", "abc")).toBe(
      "/api/sketches/sketch/live-frame?v=abc"
    );
  });
});

describe("並べる作品の画像を調べる", () => {
  it("今の回の画像だけを返し、引けない 1 件は無いのと同じに扱う", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const current = liveFrameMeta(REV, { key: "public:100", auto: false }, NOW);
    const stored: Record<string, Record<string, string>> = {
      "live-frames/now": formatLiveFrameMeta(current),
      "live-frames/before": formatLiveFrameMeta({
        ...current,
        session: "public:99",
      }),
    };
    const head = vi.fn((key: string) => {
      if (key === "live-frames/broken") return Promise.reject(new Error("r2"));
      const customMetadata = stored[key];
      return Promise.resolve(
        customMetadata === undefined ? null : { customMetadata }
      );
    });
    const found = await findLiveFrames(
      { head } as unknown as R2Bucket,
      [
        { ...PUBLIC_LIVE, id: "now" },
        { ...PUBLIC_LIVE, id: "before" },
        { ...PUBLIC_LIVE, id: "none" },
        { ...PUBLIC_LIVE, id: "broken" },
        { ...PUBLIC_LIVE, id: "ended", liveSince: null },
      ],
      NOW
    );
    expect([...found.keys()]).toEqual(["now"]);
    // 作業中でない作品では R2 を引かない。
    expect(head).not.toHaveBeenCalledWith("live-frames/ended");
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("消し損ねの掃除", () => {
  function bucket(pages: { key: string; meta?: Record<string, string> }[][]) {
    const deleted: string[] = [];
    const list = vi.fn(({ cursor }: { cursor?: string }) => {
      const index = cursor === undefined ? 0 : Number(cursor);
      const more = index + 1 < pages.length;
      return Promise.resolve({
        objects: (pages[index] ?? []).map(({ key, meta }) => ({
          key,
          customMetadata: meta,
        })),
        truncated: more,
        ...(more ? { cursor: String(index + 1) } : {}),
      });
    });
    return {
      deleted,
      list,
      r2: {
        list,
        delete: (keys: string[]) => {
          deleted.push(...keys);
          return Promise.resolve();
        },
      } as unknown as R2Bucket,
    };
  }
  const metaAt = (takenAt: number) =>
    formatLiveFrameMeta(
      liveFrameMeta(REV, { key: "public:100", auto: false }, takenAt)
    );

  it("期限を過ぎたものと読めないものだけを、一覧の続きまで見て消す", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { r2, deleted, list } = bucket([
      [
        { key: "live-frames/fresh", meta: metaAt(NOW - 1_000) },
        { key: "live-frames/old", meta: metaAt(NOW - LIVE_FRAME_TTL_MS) },
      ],
      [{ key: "live-frames/unreadable" }],
    ]);
    expect(await sweepLiveFrames(r2, NOW)).toEqual({
      scanned: 3,
      deleted: 2,
      limited: false,
    });
    expect(deleted).toEqual(["live-frames/old", "live-frames/unreadable"]);
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        prefix: "live-frames/",
        include: ["customMetadata"],
      })
    );
    log.mockRestore();
  });

  it("1 起動で引く回数に上限がある", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { r2, list } = bucket(
      Array.from({ length: LIVE_FRAME_SWEEP_PAGES + 5 }, () => [])
    );
    expect((await sweepLiveFrames(r2, NOW)).limited).toBe(true);
    expect(list).toHaveBeenCalledTimes(LIVE_FRAME_SWEEP_PAGES);
    log.mockRestore();
  });
});
