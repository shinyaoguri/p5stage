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
  saveButtonTitle,
  SKIPPED_SYNTAX_ERROR_MESSAGE,
} from "../src/scripts/sketch/save-panel";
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
