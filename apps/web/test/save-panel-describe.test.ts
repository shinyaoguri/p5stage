/**
 * 保存のボタンの説明とホバーの文面 (ADR 0099 決定 6)。
 *
 * 下書きの印を帯に別に置くのをやめ、端末へ退避した時刻を保存のボタンの説明へ畳んだ。
 * 名前は「保存」のまま動かさず (押すと何が起きるかだけ)、状態と退避は説明が持つ。
 */

import { describe, expect, it } from "vitest";

import {
  describeDraft,
  describeSaveState,
  describeSync,
  saveButtonTitle,
  SKIPPED_SYNTAX_ERROR_MESSAGE,
} from "../src/scripts/sketch/save-panel";
import type { SaveSync } from "../src/scripts/sketch/save-sync";
import type { SaveState } from "../src/scripts/sketch/sketch-saver";
import { formatSavedAt } from "../src/scripts/ui/format-saved-at";

const DIRTY: SaveState = {
  status: "dirty",
  sketchId: "AbCdEfGhIjKlMnOp",
  gist: null,
  savedAt: null,
  message: null,
  savedFiles: null,
  skippedRun: null,
  sync: null,
};

const DRAFT_AT = Date.UTC(2026, 7, 12, 5, 30);

describe("describeDraft", () => {
  it("退避していなければ何も言わない", () => {
    expect(describeDraft(null)).toBeNull();
  });

  it("退避した時刻を、端末に退避したこととあわせて言う", () => {
    expect(describeDraft(DRAFT_AT)).toBe(
      `下書きを端末に退避しました (${formatSavedAt(DRAFT_AT)})`
    );
  });
});

describe("saveButtonTitle", () => {
  it("名前の後に、未保存の変更と下書きの退避の時刻を続ける", () => {
    expect(saveButtonTitle(DIRTY, DRAFT_AT)).toBe(
      `保存 — 未保存の変更があります — 下書きを端末に退避しました (${formatSavedAt(DRAFT_AT)})`
    );
  });

  it("下書きが無ければ保存の状態だけ (保存が通ると下書きは消える)", () => {
    const saved: SaveState = { ...DIRTY, status: "saved", savedAt: DRAFT_AT };
    expect(saveButtonTitle(saved, null)).toBe(
      `保存 — ${describeSaveState(saved)}`
    );
    expect(saveButtonTitle(saved, null)).not.toContain("下書き");
  });
});

describe("describeSaveState — 構文エラーで外した実行 (#959)", () => {
  it("未保存の変更に続けて、最後の実行を自動保存していないことを言う", () => {
    expect(describeSaveState({ ...DIRTY, skippedRun: "syntax-error" })).toBe(
      `未保存の変更があります。${SKIPPED_SYNTAX_ERROR_MESSAGE}`
    );
  });

  it("前の実行の保存が着いても、外したことは言い続ける", () => {
    const saved: SaveState = {
      ...DIRTY,
      status: "saved",
      savedAt: DRAFT_AT,
      skippedRun: "syntax-error",
    };
    expect(describeSaveState(saved)).toBe(
      `保存しました (${formatSavedAt(DRAFT_AT)})。${SKIPPED_SYNTAX_ERROR_MESSAGE}`
    );
  });

  it("失敗の理由は外したことより優先する", () => {
    expect(
      describeSaveState({
        ...DIRTY,
        status: "error",
        message: "保存できませんでした",
        skippedRun: "syntax-error",
      })
    ).toBe("保存できませんでした");
  });
});

describe("describeSync — Gist へ後から送る作品の同期の様子 (#1041)", () => {
  const PENDING: SaveSync = {
    pending: 3,
    stopped: null,
    signedOut: false,
    confirmed: null,
  };

  it("同期していない作品 (PATCH の経路・分からない) では何も言わない", () => {
    expect(describeSync(null)).toBeNull();
  });

  it("自動保存の版が届いていなければ、未同期の版の数を言う", () => {
    expect(describeSync(PENDING)).toBe("未同期 3 版。Gist へ順に送ります");
  });

  it("未同期 0 版なら何も言わない (境界)", () => {
    expect(describeSync({ ...PENDING, pending: 0 })).toBeNull();
  });

  it("手動保存の版は、届くまで確定待ち、届いたら確定と言う", () => {
    expect(describeSync({ ...PENDING, pending: 1, confirmed: false })).toBe(
      "Gist への確定待ち (未同期 1 版)"
    );
    expect(describeSync({ ...PENDING, pending: 0, confirmed: true })).toBe(
      "Gist に確定しました"
    );
    // 確定した後に別のタブが足した版は、数で添える。
    expect(describeSync({ ...PENDING, pending: 2, confirmed: true })).toBe(
      "Gist に確定しました (未同期 2 版)"
    );
  });

  it("止めたら理由を言い、版が p5stage に残っていることを数で添える", () => {
    expect(describeSync({ ...PENDING, stopped: "diverged" })).toBe(
      "Gist が p5stage の外で変更されたため、Gist への同期を止めています (未同期 3 版。版は p5stage に残っています)"
    );
    for (const reason of [
      "branch",
      "missing_copy",
      "mismatch",
      "rejected",
      "gone",
    ]) {
      const text = describeSync({ ...PENDING, stopped: reason });
      expect(text).toMatch(/ため、Gist への同期を止めています/);
    }
  });

  it("知らない理由で止めても、止めたことは言う (後の版のサーバー — ADR 0158)", () => {
    expect(describeSync({ ...PENDING, stopped: "someday_reason" })).toBe(
      "Gist への同期を止めています (未同期 3 版。版は p5stage に残っています)"
    );
    expect(describeSync({ ...PENDING, pending: 0, stopped: "rejected" })).toBe(
      "GitHub が版を受け付けなかったため、Gist への同期を止めています"
    );
  });

  it("トークンを断られたら、ログインし直す案内を何より先に言う", () => {
    expect(
      describeSync({
        ...PENDING,
        signedOut: true,
        stopped: "diverged",
        confirmed: false,
      })
    ).toBe(
      "GitHub との連携が切れたため、Gist へ送れていません。ログインし直すと続きから送ります (未同期 3 版)"
    );
    // 送るものが無ければ、断られていても案内しない。
    expect(
      describeSync({ ...PENDING, pending: 0, signedOut: true })
    ).toBeNull();
  });

  it("保存の状態と、外した実行の後に続ける", () => {
    const saved: SaveState = {
      ...DIRTY,
      status: "saved",
      savedAt: DRAFT_AT,
      skippedRun: "syntax-error",
      sync: { ...PENDING, pending: 1, confirmed: false },
    };
    expect(describeSaveState(saved)).toBe(
      `保存しました (${formatSavedAt(DRAFT_AT)})。${SKIPPED_SYNTAX_ERROR_MESSAGE}。Gist への確定待ち (未同期 1 版)`
    );
  });

  it("失敗・凍結の間は、同期の様子より状態を言う", () => {
    const sync = { ...PENDING, signedOut: true };
    expect(
      describeSaveState({
        ...DIRTY,
        status: "error",
        message: "保存できませんでした",
        sync,
      })
    ).toBe("保存できませんでした");
    expect(describeSaveState({ ...DIRTY, status: "frozen", sync })).toBe(
      "Gist が削除されたため保存できません"
    );
  });
});
