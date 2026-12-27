/**
 * 一覧のカードの組み立て (Phase 5)。
 *
 * ここで見るのは**サムネイルを出せないときに黙って諦められるか**。フィードも
 * 作者のページも、サムネイルが無いだけで一覧ごと欠けてはいけない。
 */

import { describe, expect, it } from "vitest";

import {
  hideCodeOfCard,
  toSketchCards,
  toStudioLiveCards,
} from "../src/lib/sketches/card";
import type { SketchWithOwner } from "../src/lib/sketches/sketch";

const NOW = 1_800_000_000_000;
const REVISION = "c0ffee1234567890abcdef1234567890abcdef12";
const ORIGIN = "https://assets.example";

function sketch(overrides: Partial<SketchWithOwner> = {}): SketchWithOwner {
  const base = {
    id: "AbCdEfGhIjKlMnOp",
    ownerId: 1,
    gistId: "abc123abc123abc123abc123abc123ab",
    title: "波紋",
    description: "",
    visibility: "public" as const,
    createdAt: NOW,
    updatedAt: NOW,
    currentRevision: REVISION,
    revisionEtag: '"etag"',
    revisionCheckedAt: NOW,
    gistDeletedAt: null,
    deliveryBlockedAt: null,
    deliveryBlockedRevision: null,
    forkedFromSketchId: null,
    forkedFromRevision: null,
    thumbnailRevision: REVISION,
    thumbnailLayout: null,
    motionThumbnail: null,
    gistPublic: false,
    likeCount: 0,
    liveSince: null,
    studioLiveSince: null,
    studioLiveAuto: false,
    liveReactions: false,
    aiInvolvement: null,
    remixNote: "",
    listingHold: null,
    moderationHold: null,
    requiredFeature: null,
    ownerLogin: "shinyaoguri",
    ownerAvatarUrl: null,
    ...overrides,
  };
  // 作品の顔 (#679) は既定で作者の最新と同じ (区切り済み)。テストが顔の列を渡せばそれが勝つ。
  return {
    publishedRevision: base.currentRevision,
    sealedThrough: null,
    publishedThumbnailRevision: base.thumbnailRevision,
    publishedThumbnailLayout: base.thumbnailLayout,
    publishedMotionThumbnail: base.motionThumbnail,
    ...base,
  };
}

describe("toSketchCards", () => {
  it("作品ページへのリンクとサムネイルの絶対 URL を組む", () => {
    const [card] = toSketchCards([sketch()], ORIGIN, true);

    expect(card).toMatchObject({
      href: "/@shinyaoguri/AbCdEfGhIjKlMnOp",
      title: "波紋",
      ownerLogin: "shinyaoguri",
      updatedAt: NOW,
    });
    // `/t/` は配信ホストからしか出ない (ADR 0014) ので、相対 URL では届かない。
    // 鍵は作品の ID (#445)。
    expect(card?.thumbnailUrl).toBe(
      `${ORIGIN}/t/AbCdEfGhIjKlMnOp/${REVISION}.png`
    );
  });

  it("編集の回の途中なら、作者の最新ではなく作品の顔のサムネイルと版を出す (#679)", () => {
    const FACE = "f".repeat(40);
    const [card] = toSketchCards(
      [
        sketch({
          currentRevision: REVISION,
          thumbnailRevision: REVISION,
          motionThumbnail: null,
          publishedRevision: FACE,
          publishedThumbnailRevision: FACE,
          publishedMotionThumbnail: null,
        }),
      ],
      ORIGIN,
      true
    );

    expect(card?.thumbnailUrl).toBe(`${ORIGIN}/t/AbCdEfGhIjKlMnOp/${FACE}.png`);
    expect(card?.playback?.revision).toBe(FACE);
    expect(JSON.stringify(card)).not.toContain(REVISION);
  });

  it("ライブ中は編集の回の途中でも作者の最新を出す (顔がまだ無い作品も — ADR 0108 決定 2)", () => {
    const [card] = toSketchCards(
      [
        sketch({
          liveSince: NOW,
          studioLiveSince: null,
          studioLiveAuto: false,
          currentRevision: REVISION,
          thumbnailRevision: REVISION,
          motionThumbnail: null,
          publishedRevision: null,
          publishedThumbnailRevision: null,
          publishedMotionThumbnail: null,
        }),
      ],
      ORIGIN,
      true
    );

    expect(card?.live).toBe(true);
    expect(card?.thumbnailUrl).toBe(
      `${ORIGIN}/t/AbCdEfGhIjKlMnOp/${REVISION}.png`
    );
    expect(card?.playback?.revision).toBe(REVISION);
  });

  it("撮れていない作品はサムネイルを諦める", () => {
    const [card] = toSketchCards(
      [sketch({ thumbnailRevision: null })],
      ORIGIN,
      true
    );

    expect(card?.thumbnailUrl).toBeNull();
  });

  it("カードのどこにも Gist の ID を出さない (#445)", () => {
    const [card] = toSketchCards(
      [sketch({ motionThumbnail: { revision: REVISION, mime: "video/mp4" } })],
      ORIGIN,
      true
    );

    expect(card?.motionUrl).not.toBeNull();
    expect(JSON.stringify(card)).not.toContain(
      "abc123abc123abc123abc123abc123ab"
    );
  });

  it("ライブでない作品には印を付けない", () => {
    const [card] = toSketchCards([sketch()], ORIGIN, true);

    expect(card?.live).toBe(false);
  });

  it("ライブ中の作品に印を付ける", () => {
    const [card] = toSketchCards([sketch({ liveSince: NOW })], ORIGIN, true);

    expect(card?.live).toBe(true);
  });

  it("フラグが残っていても、限定公開の作品には印を付けない", () => {
    // 一覧は公開作品しか引かないが、カードの組み立てでも同じ線を引く (ADR 0011)。
    const [card] = toSketchCards(
      [sketch({ liveSince: NOW, visibility: "unlisted" })],
      ORIGIN,
      true
    );

    expect(card?.live).toBe(false);
  });

  it("配信オリジンが未設定でも一覧は成立する", () => {
    const [card] = toSketchCards([sketch()], null, true);

    expect(card?.href).toBe("/@shinyaoguri/AbCdEfGhIjKlMnOp");
    expect(card?.thumbnailUrl).toBeNull();
  });

  it("公開作品は配信中の版を動かせる (U-3 / ADR 0040)", () => {
    const [card] = toSketchCards([sketch()], ORIGIN, true);

    expect(card?.playback).toEqual({
      sketchId: "AbCdEfGhIjKlMnOp",
      revision: REVISION,
      layout: null,
    });
  });

  it("撮ったときの見え方があれば添える", () => {
    const [card] = toSketchCards(
      [
        sketch({
          thumbnailLayout: {
            viewport: { width: 800, height: 600 },
            canvas: { x: 0, y: 0, width: 400, height: 400 },
          },
        }),
      ],
      ORIGIN,
      true
    );

    expect(card?.playback?.layout).toBe("800,600,0,0,400,400");
  });

  it("限定公開・未保存の作品は動かさない", () => {
    const [unlisted, unsaved] = toSketchCards(
      [sketch({ visibility: "unlisted" }), sketch({ currentRevision: null })],
      ORIGIN,
      true
    );

    expect(unlisted?.playback).toBeNull();
    expect(unsaved?.playback).toBeNull();
  });

  describe("動くサムネイル (ADR 0042)", () => {
    const OLDER = "0123456789abcdef0123456789abcdef01234567";
    const motion = { revision: OLDER, mime: "video/mp4" } as const;

    it("撮れていれば配信オリジンの絶対 URL を組む (静止画より古い版でもよい)", () => {
      const [card] = toSketchCards(
        [sketch({ motionThumbnail: motion })],
        ORIGIN,
        true
      );

      expect(card?.motionUrl).toBe(`${ORIGIN}/t/AbCdEfGhIjKlMnOp/${OLDER}.mp4`);
    });

    it("動画のあるカードはホバー再生しない", () => {
      const [card] = toSketchCards(
        [sketch({ motionThumbnail: motion })],
        ORIGIN,
        true
      );

      expect(card?.playback).toBeNull();
    });

    it("撮れていない・静止画が無い・配信オリジンが無いなら出さない", () => {
      const [none, noStill] = toSketchCards(
        [
          sketch(),
          sketch({ motionThumbnail: motion, thumbnailRevision: null }),
        ],
        ORIGIN,
        true
      );
      const [noOrigin] = toSketchCards(
        [sketch({ motionThumbnail: motion })],
        null,
        true
      );

      expect(none?.motionUrl).toBeNull();
      // poster の無い動画は読み込むまで空の枠になる。
      expect(noStill?.motionUrl).toBeNull();
      expect(noOrigin?.motionUrl).toBeNull();
    });
  });
  it("Gist が消えた (凍結した) 作品にだけ印を付ける — サムネイルと再生はそのまま", () => {
    const [live, frozen] = toSketchCards(
      [sketch(), sketch({ id: "Frozen0000000000", gistDeletedAt: NOW })],
      ORIGIN,
      true
    );
    expect(live?.frozen).toBe(false);
    expect(frozen?.frozen).toBe(true);
    // 凍結しても最後の版と過去の版は見せる (作品ページと同じ — ADR 0026)。
    expect(frozen?.thumbnailUrl).not.toBeNull();
    expect(frozen?.playback).not.toBeNull();
  });
});

describe("toStudioLiveCards (「いま書いています」— #858 / ADR 0131)", () => {
  it("所属者にだけ見せるライブには、開いたままの一覧に外させない印を付ける (#921)", () => {
    // 外す仕組み (live-marks.ts) が引く `/api/sketches/live` は公開のライブしか載せない。
    const [card] = toStudioLiveCards(
      [sketch({ visibility: "unlisted", studioLiveSince: NOW })],
      ORIGIN
    );

    expect(card?.live).toBe(true);
    expect(card?.studioLive).toBe(true);
  });

  it("公開のライブは、ほかの一覧と同じく開いたままの一覧が外せる印にする", () => {
    const [card] = toStudioLiveCards([sketch({ liveSince: NOW })], ORIGIN);

    expect(card?.live).toBe(true);
    expect(card?.studioLive).toBe(false);
  });

  it("公開の一覧では、スタジオのライブの旗が立っていても所属者向けの印を付けない", () => {
    const [card] = toSketchCards(
      [sketch({ visibility: "unlisted", studioLiveSince: NOW })],
      ORIGIN,
      true
    );

    expect(card?.live).toBe(false);
    expect(card?.studioLive).toBe(false);
  });
});

describe("hideCodeOfCard (コードを隠したピック — #273 / ADR 0055)", () => {
  it("作品ページへのリンクを外し、限定公開でも動きの在りかを渡す", () => {
    const unlisted = sketch({ visibility: "unlisted" });
    const [card] = toSketchCards([unlisted], ORIGIN, true);
    // 一覧では限定公開は動かさない (ADR 0040)。
    expect(card?.playback).toBeNull();

    const hidden = hideCodeOfCard(card!, unlisted);
    expect(hidden.href).toBeNull();
    expect(hidden.playback).toEqual({
      sketchId: "AbCdEfGhIjKlMnOp",
      revision: REVISION,
      layout: null,
    });
    // サムネイルは残す。
    expect(hidden.thumbnailUrl).toBe(card?.thumbnailUrl);
  });

  it("動くサムネイルがあれば、ホバー再生はせずそちらに任せる", () => {
    const moving = sketch({
      visibility: "unlisted",
      motionThumbnail: { revision: REVISION, mime: "video/mp4" },
    });
    const [card] = toSketchCards([moving], ORIGIN, true);
    const hidden = hideCodeOfCard(card!, moving);
    expect(hidden.href).toBeNull();
    expect(hidden.motionUrl).not.toBeNull();
    expect(hidden.playback).toBeNull();
  });
});

describe("ライブを見せない相手のカード (#1182)", () => {
  it("カードは残し、印を外して、サムネイルと動かす版を作品の顔に戻す", () => {
    const live = sketch({
      liveSince: NOW,
      currentRevision: "b".repeat(40),
      publishedRevision: "a".repeat(40),
    });
    expect(toSketchCards([live], ORIGIN, true)[0]).toMatchObject({
      live: true,
      playback: { revision: "b".repeat(40) },
    });
    expect(toSketchCards([live], ORIGIN, false)[0]).toMatchObject({
      live: false,
      playback: { revision: "a".repeat(40) },
    });
  });
});
