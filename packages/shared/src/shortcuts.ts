/**
 * 本体とランナーの両方が見るキーボードの近道 (#178 / ADR 0031)。
 *
 * 操作モードの間はフォーカスが別オリジンの iframe (スケッチ) にあり、本体の文書には
 * keydown が届かない。そこで**ランナーが 2 つだけ**を拾って本体へ中継する:
 *
 * - ⌘/Ctrl + `\` (JIS 配列では ¥): 操作モードに入る・戻る
 * - ⌘/Ctrl + Enter: 実行
 *
 * 修飾キーの付かないキーはすべてそのままスケッチへ届く (Esc を使うスケッチとも
 * 競合しない)。判定は本体とランナー (と、スケッチ文書へ差し込むブリッジ — その中身は
 * 文字列なので同じ規則を手で書き写し、同じ表でテストする) で揃える。
 */

/** 判定に使う keydown の部分集合 (KeyboardEvent はこれを満たす)。 */
export interface ShortcutEvent {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  /** 旧 API の keyCode。IME 変換中は 229 が入る。 */
  readonly keyCode: number;
}

export type ShortcutAction = "toggle-interact" | "run";

/** IME 変換中を示す旧 keyCode。isComposing が立たないブラウザの取りこぼし対策。 */
const IME_KEY_CODE = 229;

/**
 * この keydown が近道ならその動作、そうでなければ null。
 *
 * 操作モードの切り替えは canvastage の `isSplitToggleShortcut` と同じ判定にする。
 * `e.key` が `\` か `¥`、または `e.code === "IntlYen"`。**物理キーの `Backslash`
 * では見ない** — JIS 配列ではその位置が `]` で、⌘+] はブラウザの「進む」を奪う。
 *
 * IME の変換中 (`isComposing` / keyCode 229) は除く。Alt を伴うものは除く
 * (mac の Option + ¥ は `\` を打つ操作で、近道ではない)。
 */
export function shortcutAction(event: ShortcutEvent): ShortcutAction | null {
  if (event.isComposing || event.keyCode === IME_KEY_CODE) return null;
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.key === "Enter") return "run";
  if (event.key === "\\" || event.key === "¥" || event.code === "IntlYen") {
    return "toggle-interact";
  }
  return null;
}
