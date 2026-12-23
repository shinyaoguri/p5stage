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
  isResumable,
  saveButtonTitle,
  SKIPPED_SYNTAX_ERROR_MESSAGE,
} from "../src/scripts/sketch/save-panel";
import type { SyncView } from "../src/scripts/sketch/save-sync";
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

describe("describeSync — 作者の操作が要るときだけ言う (#1041 / #1188)", () => {
  const PENDING: SyncView = { pending: 3, stopped: null, signedOut: false };
  const REMEDY =
    "保存した版は p5stage に残っています。「確かめて再開する」を押すと続けられます";

  it.each([
    ["同期していない・分からない", null],
    ["届くのを待っている", PENDING],
    ["1 版だけ待っている", { ...PENDING, pending: 1 }],
    ["届き終えた", { ...PENDING, pending: 0 }],
  ])("%s なら何も言わない", (_, sync) => {
    expect(describeSync(sync)).toBeNull();
    // 読み上げにもホバーにも、保存できたことだけが出る。
    const saved: SaveState = {
      ...DIRTY,
      status: "saved",
      savedAt: DRAFT_AT,
      sync,
    };
    const text = `保存しました (${formatSavedAt(DRAFT_AT)})`;
    expect(describeSaveState(saved)).toBe(text);
    expect(saveButtonTitle(saved, null)).toBe(`保存 — ${text}`);
  });

  it("止めたら理由と、いまできることを言う。版の数は言わない", () => {
    expect(describeSync({ ...PENDING, stopped: "diverged" })).toBe(
      `Gist が p5stage の外で変更されたため、Gist への同期を止めています。${REMEDY}`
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
      expect(text).not.toContain("未同期");
    }
  });

  it("再開する画面へ案内するのは止まっているときだけ。Gist が消えたら ZIP を案内する (#1219)", () => {
    expect(isResumable(null)).toBe(false);
    expect(isResumable(PENDING)).toBe(false);
    expect(isResumable({ ...PENDING, stopped: "diverged" })).toBe(true);
    const gone = { ...PENDING, stopped: "gone" };
    expect(isResumable(gone)).toBe(false);
    expect(describeSync(gone)).toContain("ZIP でダウンロード");
    expect(describeSync(gone)).not.toContain("再開");
  });

  it("知らない理由で止めても、止めたことは言う (後の版のサーバー — ADR 0158)", () => {
    expect(describeSync({ ...PENDING, stopped: "someday_reason" })).toBe(
      `Gist への同期を止めています。${REMEDY}`
    );
  });

  it("トークンを断られたら、ログインし直す案内を何より先に言う", () => {
    const signedOut = { ...PENDING, signedOut: true };
    const guide =
      "GitHub との連携が切れたため、Gist へ送れていません。ログインし直すと続きから送ります";
    expect(describeSync(signedOut)).toBe(guide);
    expect(describeSync({ ...signedOut, stopped: "diverged" })).toBe(guide);
    // 送るものが無ければ、断られていても案内しない (境界)。
    expect(describeSync({ ...signedOut, pending: 0 })).toBeNull();
  });

  it("保存の状態と、外した実行の後に続ける", () => {
    const saved: SaveState = {
      ...DIRTY,
      status: "saved",
      savedAt: DRAFT_AT,
      skippedRun: "syntax-error",
      sync: { ...PENDING, stopped: "diverged" },
    };
    expect(describeSaveState(saved)).toBe(
      `保存しました (${formatSavedAt(DRAFT_AT)})。${SKIPPED_SYNTAX_ERROR_MESSAGE}。Gist が p5stage の外で変更されたため、Gist への同期を止めています。${REMEDY}`
    );
  });

  it("失敗・凍結の間は、同期の案内より状態を言う (保存できていないのに保存済みと言わない)", () => {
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
