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

  it("文字の影はサイトの地 (--bg) の色で、同じ影を 2 重に重ね、手前に明暗ごとの縁を敷く (ADR 0076 / #598)", () => {
    // 影の色を設定で持たず、サイトのトークンから引く。縁は明のときだけ値が入る (tokens.css)。
    expect(
      cssVariablesFor(sanitizeSettings({ textShadowBlur: 5 }))[
        "--editor-text-shadow"
      ]
    ).toBe("var(--code-shadow-edge), 0 0 5px var(--bg), 0 0 5px var(--bg)");
  });

  it("既定 (ぼかし 0) は影を付けない (ADR 1276)", () => {
    expect(cssVariablesFor(DEFAULT_SETTINGS)["--editor-text-shadow"]).toBe(
      "none"
    );
  });

  it("前の既定のままのぼかしだけを、今の既定へ引き継ぐ (ADR 1276)", () => {
    expect(sanitizeSettings({ textShadowBlur: 3 }).textShadowBlur).toBe(0);
    expect(sanitizeSettings({ textShadowBlur: 5 }).textShadowBlur).toBe(5);
    // 新しい設定が書いた 3 は、本人が選んだ値。
    expect(
      sanitizeSettings({ textShadowBlur: 3, adaptTextColor: true })
        .textShadowBlur
    ).toBe(3);
  });

  it("作品の明るさに合わせる色は、既定の白のときだけ両側に分ける (ADR 1276)", () => {
    const variables = cssVariablesFor(DEFAULT_SETTINGS);
    expect(variables["--editor-cursor-light"]).toContain("var(--paper)");
    expect(variables["--editor-cursor-dark"]).toContain("var(--ink)");
    const chosen = cssVariablesFor(
      sanitizeSettings({ cursorColor: "#ff8800", cursorOpacity: 1 })
    );
    expect(chosen["--editor-cursor-light"]).toBe("rgb(255 136 0 / 1)");
    expect(chosen["--editor-cursor-dark"]).toBe("rgb(255 136 0 / 1)");
  });

  it("札を敷いていた頃と、それより前の使わない設定は捨てる", () => {
    const settings = sanitizeSettings({
      cardOpacity: 0.9,
      textOpacity: 0.5,
      suggestBlur: 0,
    }) as Record<string, unknown>;
    expect(settings.cardOpacity).toBeUndefined();
    expect(settings.textOpacity).toBeUndefined();
    expect(settings.suggestBlur).toBeUndefined();
  });

  it("選択範囲はコードの文字色を基準にする (明なら墨、暗なら白 — ADR 0070)", () => {
    const variables = cssVariablesFor(
      sanitizeSettings({ selectionOpacity: 0.3 })
    );
    expect(variables["--editor-selection-bg"]).toBe(
      "color-mix(in srgb, var(--fg) 30%, transparent)"
    );
  });

  it("既定テーマ以外は明暗に関係なく墨の影に紙の文字色で載せる", () => {
    const variables = cssVariablesFor(
      sanitizeSettings({
        editorTheme: "monokai",
        selectionOpacity: 0.3,
        textShadowBlur: 4,
      })
    );
    expect(variables["--editor-text-shadow"]).toBe(
      "0 0 4px var(--ink), 0 0 4px var(--ink)"
    );
    expect(variables["--editor-selection-bg"]).toBe(
      "color-mix(in srgb, var(--paper) 30%, transparent)"
    );
    expect(variables["--editor-cursor-bg"]).toBe(
      "color-mix(in srgb, var(--paper) 80%, transparent)"
    );
  });

  it("カーソルと現在行は、既定の白のままならコードの文字色に合わせる", () => {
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
      "--editor-code-opacity",
      "--editor-current-line-bg",
      "--editor-current-line-dark",
      "--editor-current-line-light",
      "--editor-cursor-bg",
      "--editor-cursor-dark",
      "--editor-cursor-light",
      "--editor-edge-padding",
      // 書体だけはエディタの外にも効く (タブ・作品の名前・コンソール・トースト)。
      "--editor-font-family",
      "--editor-line-number-opacity",
      "--editor-selection-bg",
      "--editor-selection-dark",
      "--editor-selection-light",
      "--editor-text-shadow",
      // 分割表示の比率 (split-view.css が読む — #182)。
      "--split-ratio",
    ]);
  });
});

describe("editorOptionsFor", () => {
  it("既定テーマはサイトが明なら紙の影の版を当てる (ADR 0070)", () => {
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

describe("足した項目 (#1376)", () => {
  it("既定は、項目を足す前に固定で渡していた値と Monaco の既定に等しい", () => {
    expect(editorOptionsFor(DEFAULT_SETTINGS)).toMatchObject({
      lineNumbers: "on",
      scrollBeyondLastLine: false,
      occurrencesHighlight: "off",
      selectionHighlight: false,
      folding: false,
      scrollbar: { vertical: "hidden", horizontal: "hidden" },
      letterSpacing: 0,
      fontLigatures: false,
      wordWrap: "on",
      wordWrapColumn: 80,
      wrappingIndent: "same",
      cursorSmoothCaretAnimation: "off",
      cursorSurroundingLines: 0,
      quickSuggestions: { other: true, comments: false, strings: false },
      suggestOnTriggerCharacters: true,
      acceptSuggestionOnEnter: "on",
      parameterHints: { enabled: true },
      hover: { enabled: "on" },
      colorDecorators: true,
      autoClosingBrackets: "languageDefined",
      autoClosingQuotes: "languageDefined",
      formatOnPaste: false,
    });
    expect(cssVariablesFor(DEFAULT_SETTINGS)).toMatchObject({
      "--editor-code-opacity": "1",
      "--editor-line-number-opacity": "1",
      "--editor-edge-padding": "32px",
    });
  });

  it("候補を切ると、打っている間も記号の後も出さない", () => {
    expect(
      editorOptionsFor(sanitizeSettings({ quickSuggestions: false }))
    ).toMatchObject({
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
    });
  });

  it("選んだ選択範囲の色は、文字の明暗によらずそのまま使う", () => {
    const variables = cssVariablesFor(
      sanitizeSettings({ selectionColor: "#ff8800", selectionOpacity: 0.5 })
    );
    for (const side of ["bg", "light", "dark"]) {
      expect(variables[`--editor-selection-${side}`]).toBe(
        "rgb(255 136 0 / 0.5)"
      );
    }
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
    expect(
      modelOptionsFor(
        sanitizeSettings({ tabIndent: true, bracketColors: true })
      )
    ).toMatchObject({
      insertSpaces: false,
      bracketColorizationOptions: { enabled: true },
    });
  });
});
