/**
 * サイトの明暗を切り替える (#482 / ADR 0070)。
 *
 * 決め方 (値・既定・保存のキー) は lib/color-scheme.ts、描画前に当てるのは BaseLayout の
 * インラインスクリプト、色そのものは styles/tokens.css。ここが持つのは、選んだ値を
 * 覚えて `<html data-scheme>` を差し替えることと、選ぶためのメニューを組むこと。
 *
 * 切り替えたら `COLOR_SCHEME_CHANGE_EVENT` を `window` へ流す。端末に従っている間に
 * 端末の明暗が変わったときも流す。CSS 変数を読めないもの (エディタの Monaco の
 * テーマ) は、これを拾って当て直す。
 */

import {
  COLOR_SCHEMES,
  COLOR_SCHEME_CHANGE_EVENT,
  COLOR_SCHEME_LABELS,
  COLOR_SCHEME_STORAGE_KEY,
  resolveColorScheme,
  resolveColorSchemeChoice,
  schemeAttribute,
  type ColorSchemeChoice,
  type ResolvedColorScheme,
} from "../../lib/color-scheme";
import { makeMenuItem } from "./menu";
import { SegmentedSwitch } from "./segmented-switch";
import { type IconName } from "./toolbar-button";

const LIGHT_QUERY = "(prefers-color-scheme: light)";

/** 選択肢ごとのアイコン。 */
const ICON_FOR: Readonly<Record<ColorSchemeChoice, IconName>> = {
  system: "schemeSystem",
  light: "schemeLight",
  dark: "schemeDark",
};

/** 覚えている選択。読めなければ既定 (端末に従う)。 */
export function storedColorScheme(): ColorSchemeChoice {
  try {
    return resolveColorSchemeChoice(
      localStorage.getItem(COLOR_SCHEME_STORAGE_KEY)
    );
  } catch {
    return resolveColorSchemeChoice(null);
  }
}

/** 実際に見えている明暗。 */
export function currentColorScheme(): ResolvedColorScheme {
  return resolveColorScheme(
    storedColorScheme(),
    window.matchMedia(LIGHT_QUERY).matches
  );
}

function announce(): void {
  window.dispatchEvent(
    new CustomEvent<ResolvedColorScheme>(COLOR_SCHEME_CHANGE_EVENT, {
      detail: currentColorScheme(),
    })
  );
}

/** 選んだ明暗を覚えて、その場で当てる。 */
export function setColorScheme(choice: ColorSchemeChoice): void {
  try {
    localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, choice);
  } catch {
    // 覚えられなくても、このページの間は当てる。
  }
  const attribute = schemeAttribute(choice);
  const root = document.documentElement;
  if (attribute === null) delete root.dataset.scheme;
  else root.dataset.scheme = attribute;
  announce();
}

let watching = false;

/**
 * 端末の明暗の変化を見張る。端末に従っている間だけ知らせる (選んだ明暗は端末に
 * 左右されない)。何度呼んでも見張りは 1 つ。
 */
export function watchSystemColorScheme(): void {
  if (watching) return;
  watching = true;
  window.matchMedia(LIGHT_QUERY).addEventListener("change", () => {
    if (storedColorScheme() === "system") announce();
  });
}

/**
 * 3 択の項目をパネルへ入れる。今の選択は `aria-pressed` で示す (色だけに頼らず、
 * menu.css が印も付ける)。エディタのアカウントメニューで使う。
 */
export function appendColorSchemeItems(body: HTMLElement): void {
  const items = COLOR_SCHEMES.map((choice) => {
    const item = makeMenuItem({
      label: COLOR_SCHEME_LABELS[choice],
      icon: ICON_FOR[choice],
      onClick: () => {
        setColorScheme(choice);
        sync();
      },
    });
    item.dataset.scheme = choice;
    return item;
  });
  const sync = () => {
    const current = storedColorScheme();
    for (const item of items) {
      item.setAttribute(
        "aria-pressed",
        String(item.dataset.scheme === current)
      );
    }
  };
  sync();
  for (const item of items) body.appendChild(item);
}

/**
 * サイトのフッターの明暗の 3 択 (#484)。一度決めたら滅多に触らないので、ヘッダーの帯
 * (#482 で置いた) ではなくフッターの隅に、表示モードと同じアイコンの切り替え
 * (`SegmentedSwitch`) で小さく並べる。ログインしていない人も使うので、アカウントには
 * 結び付けない。JS が無ければ切り替えられないので、器は `hidden` で置き、ここで外す。
 */
export function mountColorSchemeSwitch(host: HTMLElement): void {
  const control = new SegmentedSwitch<ColorSchemeChoice>(host, {
    label: "明暗",
    options: COLOR_SCHEMES.map((choice) => ({
      value: choice,
      icon: ICON_FOR[choice],
      label: COLOR_SCHEME_LABELS[choice],
    })),
    value: storedColorScheme(),
    onSelect: (choice) => {
      setColorScheme(choice);
      control.value = choice;
    },
  });
  watchSystemColorScheme();
  host.hidden = false;
}
