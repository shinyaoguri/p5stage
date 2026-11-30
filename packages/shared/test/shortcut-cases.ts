/**
 * 近道の判定の表 (#178 / ADR 0031)。
 *
 * 本体とランナーが使う `shortcutAction` (TS) と、スケッチ文書へ差し込むブリッジ
 * (文字列の中に手で書き写した同じ規則) の両方をこの表で確かめる。片方だけ直ると
 * 「本体では効くのにスケッチの中では効かない」になる。
 */

import type { ShortcutAction, ShortcutEvent } from "../src/shortcuts";

const BASE: ShortcutEvent = {
  key: "",
  code: "",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  keyCode: 0,
};

export interface ShortcutCase {
  readonly name: string;
  readonly event: ShortcutEvent;
  readonly expected: ShortcutAction | null;
}

const press = (overrides: Partial<ShortcutEvent>): ShortcutEvent => ({
  ...BASE,
  ...overrides,
});

export const SHORTCUT_CASES: readonly ShortcutCase[] = [
  {
    name: "⌘ + \\ (US 配列)",
    event: press({ key: "\\", code: "Backslash", metaKey: true }),
    expected: "toggle-interact",
  },
  {
    name: "Ctrl + \\",
    event: press({ key: "\\", code: "Backslash", ctrlKey: true }),
    expected: "toggle-interact",
  },
  {
    name: "⌘ + ¥ (JIS 配列、key が ¥)",
    event: press({ key: "¥", code: "IntlYen", metaKey: true }),
    expected: "toggle-interact",
  },
  {
    name: "Ctrl + ¥ (key が \\ でなくても code が IntlYen)",
    event: press({ key: "|", code: "IntlYen", ctrlKey: true }),
    expected: "toggle-interact",
  },
  {
    name: "JIS の ] の位置 (物理キー Backslash) は見ない",
    event: press({ key: "]", code: "Backslash", metaKey: true }),
    expected: null,
  },
  {
    name: "修飾キーなしの \\ はスケッチへ",
    event: press({ key: "\\", code: "Backslash" }),
    expected: null,
  },
  {
    name: "Option + ¥ (mac で \\ を打つ操作) は近道ではない",
    event: press({ key: "\\", code: "IntlYen", metaKey: true, altKey: true }),
    expected: null,
  },
  {
    name: "⌘ + Enter は実行",
    event: press({ key: "Enter", code: "Enter", metaKey: true }),
    expected: "run",
  },
  {
    name: "Ctrl + Enter は実行",
    event: press({ key: "Enter", code: "Enter", ctrlKey: true }),
    expected: "run",
  },
  {
    name: "Enter だけはスケッチへ",
    event: press({ key: "Enter", code: "Enter" }),
    expected: null,
  },
  {
    name: "Escape はスケッチへ (操作モードの出口に使わない)",
    event: press({ key: "Escape", code: "Escape", metaKey: true }),
    expected: null,
  },
  {
    name: "IME の変換中 (isComposing) は除く",
    event: press({ key: "Enter", metaKey: true, isComposing: true }),
    expected: null,
  },
  {
    name: "IME の変換中 (keyCode 229) は除く",
    event: press({ key: "\\", ctrlKey: true, keyCode: 229 }),
    expected: null,
  },
];
