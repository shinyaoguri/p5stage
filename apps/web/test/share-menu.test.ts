/**
 * 帯の「共有」の文言 (#711 / ADR 0110 決定 2) と、ライブを始める・終える項目
 * (#691 / ADR 0108)。
 *
 * 公開範囲の下では誰に見えるか (一覧に載らないなら理由) を、ライブの項目の下では何人が
 * 見ているか・始めると何が起きるか・始められないならなぜかを言う。
 */

import { describe, expect, it } from "vitest";

import {
  liveItemView,
  liveStatusLine,
  shareLabel,
  studioShareItemView,
  visibilityNote,
  type ShareState,
} from "../src/scripts/sketch/share-menu";

const SAVED_PUBLIC: ShareState = {
  sketchId: "AbCdEfGhIjKlMnOp",
  manages: true,
  listingHold: null,
  moderationHold: null,
  presence: "off",
  live: false,
  viewers: null,
  visibility: "public",
  frozen: false,
  studioTied: false,
  studioShared: false,
  studioShareOff: false,
  studioAuto: false,
  liveReleased: true,
  studioReleased: true,
  saved: true,
};

describe("liveStatusLine", () => {
  it("ライブ中は何人が見ているかを言う。0 人なら誰も見ていないと言う", () => {
    expect(
      liveStatusLine({ ...SAVED_PUBLIC, presence: "connected", viewers: 3 })
    ).toMatch(/^ライブ中 — いま 3 人が見ています/);
    expect(
      liveStatusLine({ ...SAVED_PUBLIC, presence: "connected", viewers: 0 })
    ).toMatch(/^ライブ中 — .*まだ誰も見ていません$/);
  });

  it("接続中・断られたは、そのことを言う", () => {
    expect(liveStatusLine({ ...SAVED_PUBLIC, presence: "connecting" })).toBe(
      "ライブに接続しています"
    );
    expect(liveStatusLine({ ...SAVED_PUBLIC, presence: "refused" })).toContain(
      "ライブに加わっていません"
    );
  });

  it("始められる作品でライブしていなければ、保存がいつ見えるかと、始めると何が起きるかを言う", () => {
    // ライブでない間の保存は編集の回の区切りまで作者以外に見えない (#679)。
    const line = liveStatusLine(SAVED_PUBLIC);
    expect(line).toMatch(/^ライブしていません — /);
    expect(line).toContain(
      "エディタを閉じるか 30 分保存しないと作品ページに出ます"
    );
    expect(line).toContain("始めると保存のたびに見ている人へ届き");
  });

  it("ライブにできない理由を、凍結 → 限定公開 → Gist 未保存の順に言う", () => {
    expect(
      liveStatusLine({ ...SAVED_PUBLIC, frozen: true, visibility: "unlisted" })
    ).toContain("凍結した作品");
    expect(
      liveStatusLine({ ...SAVED_PUBLIC, visibility: "unlisted", saved: false })
    ).toContain("限定公開なので");
    expect(liveStatusLine({ ...SAVED_PUBLIC, saved: false })).toContain(
      "まだ Gist に保存していない"
    );
  });

  it("スタジオに結び付いた限定公開の作品は、所属者にだけ届くと言う (#858)", () => {
    const tied = {
      ...SAVED_PUBLIC,
      visibility: "unlisted",
      studioTied: true,
    } as const;
    const line = liveStatusLine(tied);
    expect(line).toMatch(/^ライブしていません — /);
    expect(line).toContain("スタジオの所属者にだけ");
    expect(line).toContain("一覧には載りません");
    expect(
      liveStatusLine({ ...tied, presence: "connected", viewers: 2 })
    ).toMatch(/^ライブ中 — スタジオの所属者にだけ見えています。いま 2 人/);
    expect(liveItemView(tied)).toEqual({
      label: "ライブを始める",
      disabled: false,
    });
    // 結び付いていなければ今までどおり始められず、スタジオに出す道を言う。
    expect(
      liveStatusLine({ ...SAVED_PUBLIC, visibility: "unlisted" })
    ).toContain("スタジオに出すと始められます");
    expect(
      liveItemView({ ...SAVED_PUBLIC, visibility: "unlisted" }).disabled
    ).toBe(true);
  });

  it("繋がっている間は、凍結や限定公開の印より接続の状態を言う", () => {
    // 公開範囲を変えた直後など、状態が追いつく前の一瞬でも接続の側を正とする。
    expect(
      liveStatusLine({
        ...SAVED_PUBLIC,
        presence: "connected",
        visibility: "unlisted",
      })
    ).toMatch(/^ライブ中/);
  });
});

describe("liveItemView (#691)", () => {
  it("選んでいなければ「始める」。始められる作品でだけ押せる", () => {
    expect(liveItemView(SAVED_PUBLIC)).toEqual({
      label: "ライブを始める",
      disabled: false,
    });
    expect(
      liveItemView({ ...SAVED_PUBLIC, visibility: "unlisted" }).disabled
    ).toBe(true);
    expect(liveItemView({ ...SAVED_PUBLIC, frozen: true }).disabled).toBe(true);
    expect(liveItemView({ ...SAVED_PUBLIC, saved: false }).disabled).toBe(true);
  });

  it("選んでいる間は「終える」を必ず押せる (限定公開へ変えた直後でも取り消せる)", () => {
    expect(
      liveItemView({ ...SAVED_PUBLIC, live: true, visibility: "unlisted" })
    ).toEqual({ label: "ライブを終える", disabled: false });
  });
});

describe("visibilityNote (#551 / #451)", () => {
  it("今の公開範囲で誰に見えるかを言う", () => {
    expect(visibilityNote(SAVED_PUBLIC)).toContain("一覧");
    expect(
      visibilityNote({ ...SAVED_PUBLIC, visibility: "unlisted" })
    ).toContain("URL を知っている人");
  });

  it("公開でも一覧に載らない作品では、載ると言わずに理由を言う", () => {
    expect(visibilityNote({ ...SAVED_PUBLIC, listingHold: "template" })).toBe(
      "このままでは一覧に載りません (雛形から変えていません)。書き換えて保存すると載ります"
    );
    // 限定公開ならどのみち載らないので、理由は言わない。
    expect(
      visibilityNote({
        ...SAVED_PUBLIC,
        visibility: "unlisted",
        listingHold: "template",
      })
    ).not.toContain("雛形");
  });

  it("運営の処分は、公開範囲や一覧に載らない理由より先に言う", () => {
    for (const visibility of ["public", "unlisted"] as const) {
      expect(
        visibilityNote({
          ...SAVED_PUBLIC,
          visibility,
          listingHold: "template",
          moderationHold: "hidden",
        })
      ).toContain("運営の確認のため");
    }
  });
});

describe("shareLabel", () => {
  it("鍵とライブの印は読み上げられないので、今の状態を名前で言う", () => {
    expect(shareLabel(SAVED_PUBLIC, false)).toBe("共有 (公開)");
    expect(shareLabel({ ...SAVED_PUBLIC, visibility: "unlisted" }, false)).toBe(
      "共有 (限定公開)"
    );
    expect(shareLabel({ ...SAVED_PUBLIC, presence: "connected" }, false)).toBe(
      "共有 (ライブ中)"
    );
    expect(shareLabel({ ...SAVED_PUBLIC, sketchId: null }, false)).toBe(
      "共有 (まだ保存していません)"
    );
  });

  it("公開範囲を変えられない人 (作品ページの作者以外) には状態を言わない", () => {
    // 作品ページは今の値を知らないまま描く。当て推量の「限定公開」を名乗らせない。
    expect(
      shareLabel(
        { ...SAVED_PUBLIC, manages: false, visibility: "unlisted" },
        false
      )
    ).toBe("共有");
  });

  it("開いている間は、押すと閉じることを言う", () => {
    expect(shareLabel(SAVED_PUBLIC, true)).toBe("共有のメニューを閉じる");
  });
});

describe("公開の段階がライブを許していないとき (#1182)", () => {
  const closed = {
    ...SAVED_PUBLIC,
    liveReleased: false,
    studioReleased: false,
  };
  const tied = { visibility: "unlisted", studioTied: true } as const;

  it("始める操作を押せなくし、理由と、編集と保存は続けられることを言う", () => {
    expect(liveItemView(closed)).toEqual({
      label: "ライブを始める",
      disabled: true,
    });
    expect(liveStatusLine(closed)).toContain("ライブを始められません");
    expect(liveStatusLine(closed)).toContain("編集と保存は続けられます");
  });

  it("選んでいる間は、いつでも終えられる", () => {
    expect(liveItemView({ ...closed, live: true })).toEqual({
      label: "ライブを終える",
      disabled: false,
    });
  });

  it("スタジオだけが許されないなら、止めるのは所属者に見せるライブだけ", () => {
    const studioClosed = { ...SAVED_PUBLIC, studioReleased: false };
    expect(liveItemView(studioClosed).disabled).toBe(false);
    expect(liveItemView({ ...studioClosed, ...tied }).disabled).toBe(true);
    expect(liveStatusLine({ ...studioClosed, ...tied })).toContain(
      "スタジオの所属者にライブを見せられません"
    );
  });

  it("作品の側の理由があれば、そちらを先に言う", () => {
    expect(liveStatusLine({ ...closed, frozen: true })).toContain("凍結");
  });

  it("見せていないスタジオに「見せない」の項目を出さない", () => {
    const shared = { ...SAVED_PUBLIC, ...tied, studioShared: true };
    expect(studioShareItemView(shared).hidden).toBe(false);
    expect(
      studioShareItemView({ ...shared, studioReleased: false }).hidden
    ).toBe(true);
  });
});
