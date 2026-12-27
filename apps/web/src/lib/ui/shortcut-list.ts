/**
 * エディタで使えるキーの一覧 (#1297)。右のパネルの「ショートカット」が見せるものと、実際の割り当ては
 * どちらもここから作る。
 *
 * - `action`: 画面全体で受けるキー。判定は packages/shared の `shortcutAction` (ランナーと共通)。
 *   食い違わないことは test/shortcut-list.test.ts が見る
 * - `command`: コードの欄の中のキー。code-editor.ts が Monaco へ割り当てる。OS ごとの既定の違いも、
 *   ここの割り当てでそろう
 *
 * DOM にも Monaco にも触らない (Astro がサーバで一覧を描く)。
 */

import type { ShortcutAction } from "@p5stage/shared";

/** 押すキー。`mod` は mac では ⌘、それ以外では Ctrl。 */
export interface Chord {
  readonly mod?: true;
  readonly shift?: true;
  readonly alt?: true;
  readonly key:
    "Enter" | "\\" | "/" | "ArrowUp" | "ArrowDown" | "D" | "F" | "H" | "S";
}

interface Binding {
  readonly chord: Chord;
  /** mac だけ違うとき。 */
  readonly mac?: Chord;
  readonly action?: ShortcutAction;
  readonly command?: string;
}

const LIST = {
  run: [{ chord: { mod: true, key: "Enter" }, action: "run" }],
  save: [{ chord: { mod: true, key: "S" }, action: "save" }],
  code: [{ chord: { mod: true, key: "\\" }, action: "toggle-interact" }],
  split: [
    { chord: { mod: true, shift: true, key: "\\" }, action: "toggle-split" },
  ],
  find: [{ chord: { mod: true, key: "F" }, command: "actions.find" }],
  replace: [
    {
      chord: { mod: true, key: "H" },
      mac: { mod: true, alt: true, key: "F" },
      command: "editor.action.startFindReplaceAction",
    },
  ],
  format: [
    {
      chord: { shift: true, alt: true, key: "F" },
      command: "editor.action.formatDocument",
    },
  ],
  comment: [
    { chord: { mod: true, key: "/" }, command: "editor.action.commentLine" },
  ],
  moveLine: [
    {
      chord: { alt: true, key: "ArrowUp" },
      command: "editor.action.moveLinesUpAction",
    },
    {
      chord: { alt: true, key: "ArrowDown" },
      command: "editor.action.moveLinesDownAction",
    },
  ],
  copyLine: [
    {
      chord: { shift: true, alt: true, key: "ArrowDown" },
      command: "editor.action.copyLinesDownAction",
    },
  ],
  nextMatch: [
    {
      chord: { mod: true, key: "D" },
      command: "editor.action.addSelectionToNextFindMatch",
    },
  ],
} as const satisfies Record<string, readonly Binding[]>;

export type ShortcutId = keyof typeof LIST;

/** 並び順は、画面の一覧の並び順。 */
export const SHORTCUT_IDS = Object.keys(LIST) as ShortcutId[];

export function shortcutBindings(id: ShortcutId): readonly Binding[] {
  return LIST[id];
}

/** その端末で押すキー。 */
export function chordFor(binding: Binding, mac: boolean): Chord {
  return mac ? (binding.mac ?? binding.chord) : binding.chord;
}

const ARROWS: Partial<Record<Chord["key"], string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
};

/** キーの表記。mac は記号を続けて、それ以外は + でつなぐ。 */
export function shortcutLabel(id: ShortcutId, mac: boolean): string {
  return shortcutBindings(id)
    .map((binding) => {
      const { mod, shift, alt, key } = chordFor(binding, mac);
      const name = ARROWS[key] ?? key;
      return mac
        ? `${alt ? "⌥" : ""}${shift ? "⇧" : ""}${mod ? "⌘" : ""}${name}`
        : [mod && "Ctrl", shift && "Shift", alt && "Alt", name]
            .filter(Boolean)
            .join("+");
    })
    .join(" / ");
}

/** この端末が mac か。キーの表記だけに使う。 */
export function isMac(): boolean {
  return navigator.userAgent.includes("Macintosh");
}
