/**
 * 次の回のための複製 (#272)。
 *
 * 写すのはコレクションの形 (タイトル・説明・並び・準備中・締切) だけで、締切は
 * 元のスタジオを作ってからの経過を**週単位に丸めて**ずらす — 週の回数で開く
 * 授業や勉強会で、曜日と時刻がそのまま揃うように。
 */

import { describe, expect, it } from "vitest";

import {
  WEEK_MS,
  duplicateCollections,
  duplicateOffset,
  shiftDeadline,
} from "../src/lib/studios/duplicate";
import { DEADLINE_MAX } from "../src/lib/studios/input";
import type { StudioCollection } from "../src/lib/studios/studio";

const DAY = 24 * 60 * 60 * 1000;
const CREATED = Date.UTC(2027, 3, 1, 9, 0); // 2027-04-01 09:00Z

describe("duplicateOffset", () => {
  it("作ってからの経過を週単位に丸める", () => {
    expect(duplicateOffset(CREATED, CREATED + 26 * WEEK_MS)).toBe(26 * WEEK_MS);
    // 3 日あまりは切り捨て、4 日あまりは切り上げ (近い方の週)。
    expect(duplicateOffset(CREATED, CREATED + 26 * WEEK_MS + 3 * DAY)).toBe(
      26 * WEEK_MS
    );
    expect(duplicateOffset(CREATED, CREATED + 26 * WEEK_MS + 4 * DAY)).toBe(
      27 * WEEK_MS
    );
  });

  it("作ってすぐ (半週未満) なら、ずらさない", () => {
    expect(duplicateOffset(CREATED, CREATED)).toBe(0);
    expect(duplicateOffset(CREATED, CREATED + 3 * DAY)).toBe(0);
  });

  it("時計がずれて今が作った時刻より前でも、前へはずらさない", () => {
    expect(duplicateOffset(CREATED, CREATED - 2 * WEEK_MS)).toBe(0);
  });
});

describe("shiftDeadline", () => {
  it("締切を同じ幅だけ後ろへずらす。曜日と時刻はそのまま", () => {
    const deadline = Date.UTC(2027, 3, 16, 14, 59); // 金曜
    const shifted = shiftDeadline(deadline, 26 * WEEK_MS);
    expect(shifted).toBe(deadline + 26 * WEEK_MS);
    expect(new Date(shifted ?? 0).getUTCDay()).toBe(
      new Date(deadline).getUTCDay()
    );
    expect(new Date(shifted ?? 0).getUTCHours()).toBe(14);
  });

  it("締切なしは締切なしのまま", () => {
    expect(shiftDeadline(null, 26 * WEEK_MS)).toBeNull();
  });

  it("上限を超えるなら上限で止める (描けない締切を作らない)", () => {
    expect(shiftDeadline(DEADLINE_MAX - DAY, WEEK_MS)).toBe(DEADLINE_MAX);
  });
});

describe("duplicateCollections", () => {
  function collection(
    fields: Partial<StudioCollection> & { position: number }
  ): StudioCollection {
    return {
      id: `c${fields.position}`,
      studioId: "source",
      title: `第 ${fields.position} 回`,
      description: "",
      deadlineAt: null,
      draft: false,
      hostsOnly: false,
      templateSketchId: null,
      opensAt: null,
      closeAtDeadline: false,
      entryLimit: null,
      publicOnly: false,
      stageId: null,
      playSeconds: null,
      shareWork: false,
      show: null,
      resultsPublishedAt: null,
      createdAt: CREATED,
      updatedAt: CREATED,
      ...fields,
    };
  }

  it("タイトル・説明・準備中・主催だけ・雛形・締切と受付の開始 (ずらして)・締切で止める選択・1 人の上限・作業中を見せ合うか (#859) をコピーし、元の回だけを覚えて ID と時刻は落とす", () => {
    const deadline = CREATED + 2 * WEEK_MS;
    const opens = CREATED + WEEK_MS;
    expect(
      duplicateCollections(
        [
          collection({
            position: 0,
            title: "円を描く",
            description: "circle() を使う",
            deadlineAt: deadline,
            opensAt: opens,
            closeAtDeadline: true,
            entryLimit: 1,
            publicOnly: false,
            shareWork: true,
            stageId: "stage-1",
            playSeconds: 30,
          }),
          collection({
            position: 1,
            title: "準備中の回",
            draft: true,
            hostsOnly: true,
            templateSketchId: "TemplateSketch01",
          }),
        ],
        WEEK_MS
      )
    ).toEqual([
      {
        sourceId: "c0",
        title: "円を描く",
        description: "circle() を使う",
        position: 0,
        deadlineAt: deadline + WEEK_MS,
        draft: false,
        hostsOnly: false,
        templateSketchId: null,
        opensAt: opens + WEEK_MS,
        closeAtDeadline: true,
        entryLimit: 1,
        publicOnly: false,
        shareWork: true,
        stageId: "stage-1",
        playSeconds: 30,
      },
      {
        sourceId: "c1",
        title: "準備中の回",
        description: "",
        position: 1,
        deadlineAt: null,
        draft: true,
        hostsOnly: true,
        templateSketchId: "TemplateSketch01",
        opensAt: null,
        closeAtDeadline: false,
        entryLimit: null,
        publicOnly: false,
        shareWork: false,
        stageId: null,
        playSeconds: null,
      },
    ]);
  });

  it("並び順を保ち、飛び飛びの位置は 0 から詰める", () => {
    const copied = duplicateCollections(
      [
        collection({ position: 7, title: "後" }),
        collection({ position: 2, title: "先" }),
      ],
      0
    );
    expect(copied.map((item) => [item.position, item.title])).toEqual([
      [0, "先"],
      [1, "後"],
    ]);
  });

  it("コレクションが無ければ何も写さない", () => {
    expect(duplicateCollections([], WEEK_MS)).toEqual([]);
  });
});
