/**
 * テーマをページに当てる (#1298 / ADR 1298)。
 *
 * 決め方 (用意したテーマ・色の組み立て・覚える値) は lib/theme.ts、描画の前に当てるのは
 * lib/csp/pre-paint.ts、選ぶ画面は theme-picker.ts。選ぶ画面を持たないページでも
 * タブの判子などが使うので、部品には依存しない。
 */
import {
  LEGACY_SCHEME_STORAGE_KEY,
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  THEME_TOKENS,
  parseTheme,
  serializeTheme,
  themePaint,
  type ColorScheme,
  type Ground,
  type ThemeChoice,
} from "../../lib/theme";

/** 地が明るいか暗いか。保存できないときも、今のページに当てたものを返す。 */
export function currentColorScheme(): ColorScheme {
  return document.documentElement.dataset.scheme === "light" ? "light" : "dark";
}

/** いまの地と文字の色。CSS 変数を読めないもの (Monaco) に渡す。 */
export function currentGround(): Ground {
  const style = getComputedStyle(document.documentElement);
  return {
    scheme: currentColorScheme(),
    bg: style.getPropertyValue("--bg").trim(),
    fg: style.getPropertyValue("--fg").trim(),
  };
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const storedTheme = (): ThemeChoice =>
  parseTheme(
    readStored(THEME_STORAGE_KEY),
    readStored(LEGACY_SCHEME_STORAGE_KEY)
  );

/** このページで当て直したテーマ。覚えられない端末でも、選んだものを出し続ける。 */
let applied: ThemeChoice | null = null;

/** いまのテーマ。 */
export const currentTheme = (): ThemeChoice => applied ?? storedTheme();

function applyTheme(choice: ThemeChoice): void {
  applied = choice;
  const { scheme, tokens } = themePaint(choice);
  const root = document.documentElement;
  root.dataset.scheme = scheme;
  for (const name of THEME_TOKENS) {
    if (tokens === null) root.style.removeProperty(`--${name}`);
    else root.style.setProperty(`--${name}`, tokens[name]);
  }
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

/** 選んだテーマを覚えて、その場で当てる。 */
export function setTheme(choice: ThemeChoice): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, serializeTheme(choice));
    localStorage.removeItem(LEGACY_SCHEME_STORAGE_KEY);
  } catch {
    // 覚えられなくても、このページの間は当てる。
  }
  applyTheme(choice);
}

/**
 * 覚えたテーマに合わせ続ける。ほかのタブで変えたときと、履歴から戻って前の姿のまま
 * 出たときに当て直す。用意したテーマの色を更新したときは、覚えた色が古いので入れ替える。
 */
export function followStoredTheme(): void {
  const stored = readStored(THEME_STORAGE_KEY);
  const theme = storedTheme();
  if (stored !== null && stored !== serializeTheme(theme)) setTheme(theme);
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_STORAGE_KEY) applyTheme(storedTheme());
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) applyTheme(storedTheme());
  });
}
