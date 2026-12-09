import { describe, expect, it } from "vitest";

import { cssVariablesFor } from "../src/scripts/settings/css-variables";
import {
  editorOptionsFor,
  modelOptionsFor,
} from "../src/scripts/settings/editor-options";
import {
  DEFAULT_SETTINGS,
  sanitizeSettings,
} from "../src/scripts/settings/settings";

describe("cssVariablesFor", () => {
  it("色と不透明度を 1 つの色文字列に合成する", () => {
    // CSS 側で rgb() の中に var() を入れるとミニファイアに落とされるため、
    // 合成済みの値を渡すことが前提になっている。
    const variables = cssVariablesFor(
      sanitizeSettings({ cursorColor: "#ff8800", cursorOpacity: 0.5 })
    );
    expect(variables["--editor-cursor-bg"]).toBe("rgb(255 136 0 / 0.5)");
  });

  it("分割表示の比率を単位なしの数で渡す (#182)", () => {
    // CSS 側で calc(var(--split-ratio) * 100%) に掛けるので、単位を付けると壊れる。
    const variables = cssVariablesFor(sanitizeSettings({ splitRatio: 0.35 }));
    expect(variables["--split-ratio"]).toBe("0.35");
  });

  it("札の地はサイトの墨 (--bg) を濃さの割合で透かす (ADR 0068)", () => {
    // 地の色を設定で持たず、サイトのトークンから引く。割合は丸めた整数
    // (0.85 * 100 は 85.00000000000001 になる)。
    expect(
      cssVariablesFor(sanitizeSettings({ cardOpacity: 0.85 }))[
        "--editor-card-bg"
      ]
    ).toBe("color-mix(in srgb, var(--bg) 85%, transparent)");
    expect(cssVariablesFor(DEFAULT_SETTINGS)["--editor-card-bg"]).toBe(
      "color-mix(in srgb, var(--bg) 80%, transparent)"
    );
  });

  it("札は下限より薄くできない (保存値が下限を割っていても丸める)", () => {
    // 白文字と影の頃の「不透明度 0.5」のような値を持ち込まれても、読めない薄さに
    // ならない。
    expect(sanitizeSettings({ cardOpacity: 0.3 }).cardOpacity).toBe(0.8);
  });

  it("影で読ませていた頃の設定は捨てる", () => {
    const settings = sanitizeSettings({
      textOpacity: 0.5,
      textShadowBlur: 6,
      suggestBlur: 0,
    }) as Record<string, unknown>;
    expect(settings.textOpacity).toBeUndefined();
    expect(settings.textShadowBlur).toBeUndefined();
    expect(settings.suggestBlur).toBeUndefined();
  });

  it("選択範囲は札の上の文字色を基準にする (明なら墨、暗なら白 — ADR 0070)", () => {
    const variables = cssVariablesFor(
      sanitizeSettings({ selectionOpacity: 0.3 })
    );
    expect(variables["--editor-selection-bg"]).toBe(
      "color-mix(in srgb, var(--fg) 30%, transparent)"
    );
  });

  it("既定テーマ以外は明暗に関係なく墨の札に紙の文字色で載せる", () => {
    const variables = cssVariablesFor(
      sanitizeSettings({ editorTheme: "monokai", selectionOpacity: 0.3 })
    );
    expect(variables["--editor-card-bg"]).toBe(
      "color-mix(in srgb, var(--ink) 80%, transparent)"
    );
    expect(variables["--editor-selection-bg"]).toBe(
      "color-mix(in srgb, var(--paper) 30%, transparent)"
    );
    expect(variables["--editor-cursor-bg"]).toBe(
      "color-mix(in srgb, var(--paper) 80%, transparent)"
    );
  });

  it("カーソルと現在行は、既定の白のままなら札の上の文字色に合わせる", () => {
    const variables = cssVariablesFor(DEFAULT_SETTINGS);
    expect(variables["--editor-cursor-bg"]).toBe(
      `color-mix(in srgb, var(--fg) ${Math.round(DEFAULT_SETTINGS.cursorOpacity * 100)}%, transparent)`
    );
    expect(variables["--editor-current-line-bg"]).toBe(
      `color-mix(in srgb, var(--fg) ${Math.round(DEFAULT_SETTINGS.currentLineOpacity * 100)}%, transparent)`
    );
  });

  it("CSS が読む変数をすべて埋める", () => {
    // 変数が欠けると、その項目だけ前の設定が残り続ける。
    expect(Object.keys(cssVariablesFor(DEFAULT_SETTINGS)).sort()).toEqual([
      "--editor-card-bg",
      "--editor-current-line-bg",
      "--editor-cursor-bg",
      // 書体だけはエディタの外にも効く (タブ・作品の名前・コンソール・トースト)。
      "--editor-font-family",
      "--editor-selection-bg",
      // 分割表示の比率 (split-view.css が読む — #182)。
      "--split-ratio",
    ]);
  });
});

describe("editorOptionsFor", () => {
  it("既定テーマはサイトが明なら紙の札の版を当てる (ADR 0070)", () => {
    expect(editorOptionsFor(DEFAULT_SETTINGS, "light").theme).toBe(
      "transparent-light"
    );
    expect(editorOptionsFor(DEFAULT_SETTINGS, "dark").theme).toBe(
      "transparent-dark"
    );
    expect(editorOptionsFor(DEFAULT_SETTINGS).theme).toBe("transparent-dark");
    expect(
      editorOptionsFor(sanitizeSettings({ editorTheme: "nord" }), "light").theme
    ).toBe("nord");
  });

  it("行の高さは倍率から px に直す", () => {
    // Monaco の lineHeight は px。倍率のまま渡すと 1.5px の行になる。
    const options = editorOptionsFor(
      sanitizeSettings({ fontSize: 20, lineHeight: 1.5 })
    );
    expect(options.lineHeight).toBe(30);
  });

  it("括弧の強調を Monaco の語彙に直す", () => {
    expect(
      editorOptionsFor(sanitizeSettings({ bracketMatching: true }))
        .matchBrackets
    ).toBe("always");
    expect(
      editorOptionsFor(sanitizeSettings({ bracketMatching: false }))
        .matchBrackets
    ).toBe("never");
  });

  it("ガイドは有効なときだけ現在位置も強調する", () => {
    const on = editorOptionsFor(
      sanitizeSettings({ indentGuides: true, bracketPairGuides: false })
    );
    expect(on.guides).toEqual({
      indentation: true,
      highlightActiveIndentation: true,
      bracketPairs: false,
      highlightActiveBracketPair: false,
    });
  });

  it("カーソルの幅は Monaco 側に渡す (CSS では固定しない)", () => {
    // CSS で幅を固定すると、ブロックや下線を選んでも線の幅に潰れる。
    expect(
      editorOptionsFor(sanitizeSettings({ cursorWidth: 3 })).cursorWidth
    ).toBe(3);
    expect(cssVariablesFor(DEFAULT_SETTINGS)["--editor-cursor-width"]).toBe(
      undefined
    );
  });
});

describe("modelOptionsFor", () => {
  it("タブ幅と括弧の色分けはモデル側のオプションになる", () => {
    // 括弧の色分けはエディタのオプション (`bracketPairColorization`) では切れない。
    // 渡しても `ModelService` を通らない自前のモデルには届かず、括弧だけが既定色で
    // 光り続ける (#22)。モデルへ渡すものが増えたらここに出る。
    expect(modelOptionsFor(sanitizeSettings({ tabSize: 4 }))).toEqual({
      tabSize: 4,
      insertSpaces: true,
      bracketColorizationOptions: {
        enabled: false,
        independentColorPoolPerBracketType: false,
      },
    });
  });
});
