/**
 * エディタの保存の状態の言葉 (ADR 1461)。「保存」ボタンが無いので、次に起きることと
 * できることを状態そのものが言う。端末へ退避した時刻は、乗せたときの説明が持つ
 * (ADR 0099 決定 6)。
 */

import { describe, expect, it } from "vitest";

import {
  describeDraft,
  describeSave,
  describeSync,
  isResumable,
  saveTitle,
  shortSaveLabel,
} from "../src/scripts/sketch/save-panel";
import type { SyncView } from "../src/scripts/sketch/save-sync";
import type { SaveState } from "../src/scripts/sketch/sketch-saver";
import { formatSavedAt } from "../src/scripts/ui/format-saved-at";

const DIRTY: SaveState = {
  status: "dirty",
  sketchId: "AbCdEfGhIjKlMnOp",
  gist: { id: "g", url: "https://gist.github.com/u/g", revision: "cafe1234" },
  savedAt: null,
  message: null,
  failure: null,
  limitedUntil: null,
  pending: "run",
  savedFiles: null,
  skippedRun: null,
  sync: null,
};

const DRAFT_AT = Date.UTC(2026, 7, 12, 5, 30);

const SAVED: SaveState = {
  ...DIRTY,
  status: "saved",
  savedAt: DRAFT_AT,
  pending: null,
};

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

describe("saveTitle — 状態に乗せたときの説明", () => {
  it("状態の後に、下書きの退避の時刻を続ける", () => {
    expect(saveTitle(DIRTY, DRAFT_AT)).toBe(
      `未保存。実行すると保存します。下書きを端末に退避しました (${formatSavedAt(DRAFT_AT)})`
    );
  });

  it("保存が通って下書きが無ければ、保存した時刻だけ", () => {
    expect(saveTitle(SAVED, null)).toBe(`${formatSavedAt(DRAFT_AT)} に保存`);
  });

  it("保存できない間は、同期の案内より状態を言う", () => {
    const sync = { pending: 3, stopped: null, signedOut: true };
    const failed: SaveState = {
      ...DIRTY,
      status: "error",
      failure: "rejected",
      message: "保存できませんでした",
      sync,
    };
    expect(saveTitle(failed, null)).toBe("保存できませんでした");
    expect(saveTitle({ ...DIRTY, status: "frozen", sync }, null)).toBe(
      "Gist が削除されたため保存できません"
    );
  });
});

describe("describeSave — 次に起きることと、できること (ADR 1461)", () => {
  it("まだ作品でない下書きは、このブラウザにだけあると言う", () => {
    expect(
      describeSave({ ...DIRTY, status: "unsaved", sketchId: null, gist: null })
    ).toMatchObject({
      words: "下書き",
      detail: "下書き (このブラウザだけ)",
      action: null,
    });
  });

  it.each([
    ["run", "未保存。実行すると保存します", null],
    ["soon", "未保存。まもなく保存します", null],
    ["manual", "戻した下書きは未保存です", "save"],
  ] as const)("送っていない変更 (%s)", (pending, detail, action) => {
    expect(describeSave({ ...DIRTY, pending })).toMatchObject({
      status: "dirty",
      words: "未保存",
      detail,
      action,
    });
  });

  it("構文エラーで外した実行は、読み上げにも渡し、このまま保存もできる (#959)", () => {
    expect(
      describeSave({ ...DIRTY, skippedRun: "syntax-error" })
    ).toMatchObject({
      words: "構文エラー",
      detail: "構文エラーのため未保存です",
      action: "save",
      announce: true,
    });
  });

  it.each([
    ["offline", "オフライン", "未保存。つながったら自動で保存します", "retry"],
    [
      "server",
      "保存できません",
      "保存できません。自動でやり直しています",
      "retry",
    ],
    ["loggedOut", "未保存", "理由", "login"],
    ["terms", "未保存", "理由", "terms"],
    [
      "conflict",
      "ほかで更新あり",
      "未保存。ほかの場所で先に保存されました",
      "merge",
    ],
    ["limited", "14:30 まで待機", "理由", null],
    // 直し方は理由にしか書いていないので、見える所に出す。
    ["rejected", "理由", "理由", null],
  ] as const)("保存できない (%s)", (failure, words, detail, action) => {
    const failed: SaveState = {
      ...DIRTY,
      status: "error",
      failure,
      message: "理由",
      limitedUntil:
        failure === "limited" ? new Date(2026, 7, 12, 14, 30).getTime() : null,
    };
    expect(describeSave(failed)).toMatchObject({
      status: "failed",
      words,
      detail,
      action,
    });
    // 閉じている間に開くボタンへ添えるのも同じ一語。長い理由だけは、保存できないことだけを言う。
    expect(shortSaveLabel(failed)).toBe(
      failure === "rejected" ? "保存できません" : words
    );
  });

  it("作品を作れなかったときは、自動でやり直すとは言わない", () => {
    const failed: SaveState = {
      ...DIRTY,
      status: "error",
      failure: "offline",
      message: "理由",
      gist: null,
    };
    expect(describeSave({ ...failed, sketchId: null })).toMatchObject({
      words: "オフライン",
      detail: "理由",
      action: null,
    });
    // 器だけできていれば「作品にする」はもう無いので、ここからやり直す。
    expect(describeSave(failed)).toMatchObject({
      words: "オフライン",
      detail: "理由",
      action: "retry",
    });
  });

  it("GitHub との連携が切れたら、保存済みでもログインし直す道を出す", () => {
    const sync = { pending: 3, stopped: null, signedOut: true };
    expect(describeSave({ ...SAVED, sync })).toMatchObject({
      status: "failed",
      action: "login",
    });
    expect(shortSaveLabel({ ...SAVED, sync })).toBe("Gist に未送信");
    expect(shortSaveLabel(SAVED)).toBe("");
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
    // 状態にもホバーにも、保存できたことだけが出る。
    const text = `${formatSavedAt(DRAFT_AT)} に保存`;
    expect(describeSave({ ...SAVED, sync }).words).toBe(text);
    expect(saveTitle({ ...SAVED, sync }, null)).toBe(text);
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

  it("保存の状態の後に続ける", () => {
    expect(
      saveTitle({ ...SAVED, sync: { ...PENDING, stopped: "diverged" } }, null)
    ).toBe(
      `${formatSavedAt(DRAFT_AT)} に保存。Gist が p5stage の外で変更されたため、Gist への同期を止めています。${REMEDY}`
    );
  });
});
