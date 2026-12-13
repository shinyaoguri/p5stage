/**
 * 古い版のサムネイルの回収の匙加減 (#189 / ADR 0036)。
 *
 * 回収そのものは Cron からしか走らず、境界を実地で試すには**保存して 30 日待つ**しか
 * ない。「どのサムネイルを残し、どれをいつ消すか」をここで固定する。
 *
 * 間違うと作品の顔が消える方向に効くので、**残す側** (今の 1 枚・置き換えたサムネイルが
 * まだ無い版・猶予の内) を厚く見る。
 */

import { describe, expect, it } from "vitest";

import { orphanCutoff } from "../src/lib/assets/gc-plan";
import { parseThumbnailKey, thumbnailKey } from "../src/lib/sketches/thumbnail";
import {
  nextThumbnailMark,
  planSketchThumbnailGc,
  planThumbnailGc,
  type StoredThumbnail,
  THUMBNAIL_GC_GRACE_DAYS,
  thumbnailGraceMillis,
} from "../src/lib/sketches/thumbnail-gc-plan";

const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_MS = THUMBNAIL_GC_GRACE_DAYS * DAY_MS;
const NOW = 1_800_000_000_000;
const CUTOFF = orphanCutoff(NOW, GRACE_MS);

/** 版の名前。本物と同じ 16 進 40 桁にする。 */
const rev = (digit: string): string => digit.repeat(40);

const A = rev("a");
const B = rev("b");
const C = rev("c");
const D = rev("d");

/** `daysAgo` 日前に上がったサムネイル。 */
function uploaded(revision: string, daysAgo: number): StoredThumbnail {
  return { revision, uploadedAt: NOW - daysAgo * DAY_MS };
}

describe("parseThumbnailKey", () => {
  it("thumbnailKey が作ったキーから元の組が戻る", () => {
    const sketchId = "Sk3tch_Id-012345";

    expect(parseThumbnailKey(thumbnailKey(sketchId, A))).toEqual({
      sketchId,
      revision: A,
    });
  });

  it("別の前置きのオブジェクトは読まない (リビジョンのコピーをサムネイルと取り違えない)", () => {
    expect(parseThumbnailKey("gists/abc/def.png")).toBeNull();
  });

  it("拡張子が違うものは読まない", () => {
    expect(parseThumbnailKey("thumbs/abc/def.json")).toBeNull();
  });

  it("階層が合わないものは読まない", () => {
    expect(parseThumbnailKey("thumbs/abc.png")).toBeNull();
    expect(parseThumbnailKey("thumbs/abc/def/ghi.png")).toBeNull();
  });

  it("どちらかが空なら読まない", () => {
    expect(parseThumbnailKey("thumbs//def.png")).toBeNull();
    expect(parseThumbnailKey("thumbs/abc/.png")).toBeNull();
  });
});

describe("thumbnailGraceMillis", () => {
  it("設定が無ければ 30 日 (Issue #189 の決定)", () => {
    expect(thumbnailGraceMillis(undefined)).toBe(30 * DAY_MS);
  });

  it("E2E は時間で縮められる", () => {
    expect(thumbnailGraceMillis("1")).toBe(60 * 60 * 1000);
    expect(thumbnailGraceMillis("0")).toBe(0);
  });

  it("読めない値は 30 日へ倒す — 孤児 blob の 7 日にも、短い方にも倒さない", () => {
    expect(thumbnailGraceMillis("")).toBe(30 * DAY_MS);
    expect(thumbnailGraceMillis("いつか")).toBe(30 * DAY_MS);
    expect(thumbnailGraceMillis("-1")).toBe(30 * DAY_MS);
  });
});

describe("planThumbnailGc", () => {
  it("今の版に置き換わってから猶予を過ぎた古い版を消す", () => {
    const plan = planThumbnailGc(B, [uploaded(A, 40), uploaded(B, 31)], CUTOFF);

    expect(plan).toEqual({ due: [A], waiting: 0, nextSupersededAt: null });
  });

  it("置き換わってから猶予の内なら消さずに数える", () => {
    // 古い版そのものは 40 日前のサムネイルでも、置き換わったのは 29 日前。
    const plan = planThumbnailGc(B, [uploaded(A, 40), uploaded(B, 29)], CUTOFF);

    expect(plan).toEqual({
      due: [],
      waiting: 1,
      nextSupersededAt: NOW - 29 * DAY_MS,
    });
  });

  it("ちょうど猶予が経った版は消す (境界は含む)", () => {
    const stored = [
      uploaded(A, 40),
      { revision: B, uploadedAt: NOW - GRACE_MS },
    ];

    expect(planThumbnailGc(B, stored, CUTOFF).due).toEqual([A]);
  });

  it("1ms 足りない版は残す", () => {
    const stored = [
      uploaded(A, 40),
      { revision: B, uploadedAt: NOW - GRACE_MS + 1 },
    ];

    expect(planThumbnailGc(B, stored, CUTOFF)).toEqual({
      due: [],
      waiting: 1,
      nextSupersededAt: NOW - GRACE_MS + 1,
    });
  });

  it("今の 1 枚は、どれだけ古くても残す", () => {
    const plan = planThumbnailGc(A, [uploaded(A, 400)], CUTOFF);

    expect(plan).toEqual({ due: [], waiting: 0, nextSupersededAt: null });
  });

  it("今の 1 枚は、後から上がった古いサムネイルがあっても残す", () => {
    // 撮影が保存に追いつかなかった・2 つのタブが競った、で今の 1 枚より後に上がった
    // サムネイルが残ることがある。時刻だけで決めると作品の顔を消す。
    const plan = planThumbnailGc(
      A,
      [uploaded(A, 90), uploaded(B, 80), uploaded(C, 70)],
      CUTOFF
    );

    expect(plan.due).not.toContain(A);
    expect(plan).toEqual({ due: [B], waiting: 0, nextSupersededAt: null });
  });

  it("置き換えたサムネイルがまだ無い版は、今の 1 枚でなくても残す", () => {
    // R2 へ書いた後、D1 が進む前に回収が走った形。次の瞬間に今の 1 枚になる。
    const plan = planThumbnailGc(A, [uploaded(A, 90), uploaded(B, 80)], CUTOFF);

    expect(plan).toEqual({ due: [], waiting: 0, nextSupersededAt: null });
  });

  it("今の 1 枚が無い作品 (thumbnail_revision が NULL) からは何も消さない", () => {
    const plan = planThumbnailGc(
      null,
      [uploaded(A, 90), uploaded(B, 80), uploaded(C, 70)],
      CUTOFF
    );

    expect(plan).toEqual({ due: [], waiting: 0, nextSupersededAt: null });
  });

  it("古い版が複数あれば、版ごとに「次のサムネイルが上がった時刻」から数える", () => {
    // A は 50 日前、B は 35 日前、C は 10 日前に置き換わった。
    const plan = planThumbnailGc(
      D,
      [uploaded(A, 60), uploaded(B, 50), uploaded(C, 35), uploaded(D, 10)],
      CUTOFF
    );

    expect(plan).toEqual({
      due: [A, B],
      waiting: 1,
      nextSupersededAt: NOW - 10 * DAY_MS,
    });
  });

  it("R2 の一覧の順 (キーの順) に依らない", () => {
    const plan = planThumbnailGc(
      D,
      [uploaded(D, 10), uploaded(B, 50), uploaded(A, 60), uploaded(C, 35)],
      CUTOFF
    );

    expect(plan).toEqual({
      due: [A, B],
      waiting: 1,
      nextSupersededAt: NOW - 10 * DAY_MS,
    });
  });

  it("撮れなかったスケッチ: 今の版より古い 1 枚を指したままでも、その 1 枚は残す", () => {
    // `thumbnail_revision` (B) は `current_revision` より古い。B より後のサムネイルは無い。
    const plan = planThumbnailGc(
      B,
      [uploaded(A, 400), uploaded(B, 300)],
      CUTOFF
    );

    expect(plan).toEqual({ due: [A], waiting: 0, nextSupersededAt: null });
  });

  it("一覧が途中で切れて今の 1 枚が見えなくても、消すのは置き換えたサムネイルが古い版だけ", () => {
    const plan = planThumbnailGc(
      D,
      [uploaded(A, 60), uploaded(B, 50), uploaded(C, 20)],
      CUTOFF
    );

    // A は B に、B は C に置き換わった。C を置き換えたサムネイルは一覧に無いので残す。
    expect(plan).toEqual({
      due: [A],
      waiting: 1,
      nextSupersededAt: NOW - 20 * DAY_MS,
    });
  });

  it("猶予 0 でも、今の 1 枚と最後に上がったサムネイルは残る", () => {
    const plan = planThumbnailGc(
      B,
      [uploaded(A, 2), uploaded(B, 1), uploaded(C, 0)],
      orphanCutoff(NOW, 0)
    );

    expect(plan).toEqual({ due: [A], waiting: 0, nextSupersededAt: null });
  });

  it("サムネイルが 1 枚も無ければ何もしない", () => {
    expect(planThumbnailGc(A, [], CUTOFF)).toEqual({
      due: [],
      waiting: 0,
      nextSupersededAt: null,
    });
  });
});

describe("planSketchThumbnailGc (動くサムネイル — ADR 0042)", () => {
  const sketchId = "Sk3tch_Id-012345";
  const still = (revision: string, daysAgo: number) => ({
    key: thumbnailKey(sketchId, revision),
    uploadedAt: NOW - daysAgo * DAY_MS,
  });
  const motion = (revision: string, daysAgo: number, ext = "webm") => ({
    key: `thumbs/${sketchId}/${revision}.${ext}`,
    uploadedAt: NOW - daysAgo * DAY_MS,
  });
  /** 今の 1 枚。顔の 1 枚 (#679) は既定で今と同じ (区切り済み)。 */
  const current = (
    thumbnailRevision: string | null,
    motionRevision: string | null,
    published: {
      thumbnail?: string | null;
      motion?: string | null;
    } = {}
  ) => ({
    sketchId,
    thumbnailRevision,
    motionRevision,
    publishedThumbnailRevision: published.thumbnail ?? thumbnailRevision,
    publishedMotionRevision: published.motion ?? motionRevision,
  });

  it("静止画と動画をそれぞれの今の 1 枚で判定する", () => {
    const plan = planSketchThumbnailGc(
      current(C, B),
      [
        still(A, 90),
        still(B, 80),
        still(C, 70),
        motion(A, 90, "mp4"),
        motion(B, 80),
      ],
      CUTOFF
    );
    // 静止画は A・B (C に置き換わった)、動画は A (B に置き換わった) を消す。
    expect([...plan.keys].sort()).toEqual(
      [
        thumbnailKey(sketchId, A),
        thumbnailKey(sketchId, B),
        `thumbs/${sketchId}/${A}.mp4`,
      ].sort()
    );
  });

  it("動画が上がっても、今の静止画より新しい静止画は消さない (種別を混ぜない)", () => {
    // 静止画の今の 1 枚は B。B の後に上がった静止画は無いが、動画は後から上がっている。
    const plan = planSketchThumbnailGc(
      current(B, C),
      [still(A, 90), still(B, 80), still(C, 70), motion(C, 60)],
      CUTOFF
    );
    // 静止画 C は今の 1 枚 (B) より新しく、置き換えた静止画が無いので残る。
    expect(plan.keys).toEqual([thumbnailKey(sketchId, A)]);
  });

  it("今の動画が無ければ動画は消さない", () => {
    const plan = planSketchThumbnailGc(
      current(B, null),
      [motion(A, 90), motion(B, 80)],
      CUTOFF
    );
    expect(plan.keys).toEqual([]);
  });

  it("編集の回の途中なら、作品の顔の 1 枚 (今より古い) を猶予を過ぎても残す (#679)", () => {
    // 今の 1 枚は C だが、作者以外に見せているのは区切った時点の A。B は顔でも今でもない。
    const plan = planSketchThumbnailGc(
      current(C, C, { thumbnail: A, motion: A }),
      [
        still(A, 90),
        still(B, 80),
        still(C, 70),
        motion(A, 90),
        motion(B, 80),
        motion(C, 70),
      ],
      CUTOFF
    );
    expect([...plan.keys].sort()).toEqual(
      [thumbnailKey(sketchId, B), `thumbs/${sketchId}/${B}.webm`].sort()
    );
  });

  it("読めないキー・別の Gist のキーは数えない", () => {
    const plan = planSketchThumbnailGc(
      current(B, B),
      [
        { key: `thumbs/${sketchId}/${A}.mov`, uploadedAt: NOW - 90 * DAY_MS },
        motion(A, 90),
        { key: `thumbs/other/${C}.webm`, uploadedAt: NOW - 85 * DAY_MS },
        motion(B, 80),
      ],
      CUTOFF
    );
    expect(plan.keys).toEqual([`thumbs/${sketchId}/${A}.webm`]);
  });

  it("次に見に来る時刻は、静止画と動画のうち早く置き換わった方 (ADR 0134)", () => {
    // 静止画の A は 20 日前に B に、動画の A は 25 日前に B に置き換わった。どちらも猶予の内。
    const plan = planSketchThumbnailGc(
      current(B, B),
      [still(A, 90), still(B, 20), motion(A, 90), motion(B, 25)],
      CUTOFF
    );
    expect(plan.keys).toEqual([]);
    expect(plan.waiting).toBe(2);
    expect(plan.nextSupersededAt).toBe(NOW - 25 * DAY_MS);
  });

  it("消せるものを消した後に待つものが無ければ、次に見に来る時刻は無い", () => {
    const plan = planSketchThumbnailGc(
      current(B, B),
      [still(A, 90), still(B, 80), motion(A, 90), motion(B, 80)],
      CUTOFF
    );
    expect(plan.keys).toHaveLength(2);
    expect(plan.nextSupersededAt).toBeNull();
  });

  it("守っている顔の 1 枚は待ちに数えない (区切りが印を付け直す)", () => {
    // 顔は A、今は C。A は猶予を過ぎていても残すので、次に見に来る理由にならない。
    const plan = planSketchThumbnailGc(
      current(C, null, { thumbnail: A }),
      [still(A, 90), still(B, 10), still(C, 5)],
      CUTOFF
    );
    expect(plan.keys).toEqual([]);
    // B は 5 日前に C に置き換わった。
    expect(plan.nextSupersededAt).toBe(NOW - 5 * DAY_MS);
  });
});

describe("nextThumbnailMark (ADR 0134)", () => {
  const previous = CUTOFF - DAY_MS;

  it("めくり切ったら、猶予の内のいちばん早い置き換えの時刻にする", () => {
    expect(
      nextThumbnailMark(
        {
          previous,
          complete: true,
          deleted: 3,
          nextSupersededAt: NOW - 5 * DAY_MS,
        },
        NOW
      )
    ).toBe(NOW - 5 * DAY_MS);
  });

  it("めくり切って待つものが無ければ、印を消す", () => {
    expect(
      nextThumbnailMark(
        { previous, complete: true, deleted: 0, nextSupersededAt: null },
        NOW
      )
    ).toBeNull();
  });

  it("打ち切って消せたなら、印を残して次の起動がもう一度見る", () => {
    const next = nextThumbnailMark(
      { previous, complete: false, deleted: 1, nextSupersededAt: null },
      NOW
    );
    expect(next).toBe(previous);
    expect(next).not.toBeNull();
    expect(next! <= CUTOFF).toBe(true);
  });

  it("打ち切って何も消せなかったなら、待ちの時刻か今まで先送りする (毎日予算を使い切らない)", () => {
    expect(
      nextThumbnailMark(
        {
          previous,
          complete: false,
          deleted: 0,
          nextSupersededAt: NOW - 2 * DAY_MS,
        },
        NOW
      )
    ).toBe(NOW - 2 * DAY_MS);
    // 打ち切った作品の印は消さない — 見えなかった分が置き去りになる。
    expect(
      nextThumbnailMark(
        { previous, complete: false, deleted: 0, nextSupersededAt: null },
        NOW
      )
    ).toBe(NOW);
  });
});
