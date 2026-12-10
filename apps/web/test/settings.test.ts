import { describe, expect, it } from "vitest";

import { LICENSES } from "../src/lib/sketches/license";
import {
  HIDDEN_SETTING_KEYS,
  SETTING_DEFS,
  SETTING_GROUPS,
  type SettingKey,
} from "../src/scripts/settings/definitions";
import {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  withSetting,
} from "../src/scripts/settings/settings";

describe("設定の宣言", () => {
  it("すべての項目がちょうど 1 度だけ、設定パネルか隠す表のどちらかに並ぶ", () => {
    // 項目を足したのにグループへ入れ忘れると、既定値だけあって
    // 誰も触れない設定になる (定義とパネルが乖離する最初の一歩)。
    // パネルに出さない項目は、別の操作で変えると宣言した表に載せる (#182)。
    const listed = [
      ...SETTING_GROUPS.flatMap((group) => group.keys),
      ...HIDDEN_SETTING_KEYS,
    ];
    const defined = Object.keys(SETTING_DEFS) as SettingKey[];

    expect([...listed].sort()).toEqual([...defined].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("数値の既定値は範囲の中にある", () => {
    for (const [key, def] of Object.entries(SETTING_DEFS)) {
      if (def.kind !== "number") continue;
      expect(def.min, key).toBeLessThanOrEqual(def.default);
      expect(def.max, key).toBeGreaterThanOrEqual(def.default);
    }
  });

  it("選択肢を持つ項目の既定値はその選択肢にある", () => {
    for (const [key, def] of Object.entries(SETTING_DEFS)) {
      if (def.kind !== "enum") continue;
      expect(
        def.options.map((option) => option.value),
        key
      ).toContain(def.default);
    }
  });
});

describe("sanitizeSettings", () => {
  it("分割表示の配置と比率を読み、壊れた値は倒す (#182)", () => {
    expect(DEFAULT_SETTINGS.layout).toBe("overlay");
    expect(sanitizeSettings({ layout: "split" }).layout).toBe("split");
    // 知らない配置 (先の版で足した値など) は重ね表示へ戻す。
    expect(sanitizeSettings({ layout: "stacked" }).layout).toBe("overlay");
    expect(sanitizeSettings({ splitRatio: 0.65 }).splitRatio).toBe(0.65);
    // 仕切りが画面の端に張り付いて掴めなくなる値は端で止める。
    expect(sanitizeSettings({ splitRatio: 0.99 }).splitRatio).toBe(0.8);
    expect(sanitizeSettings({ splitRatio: 0 }).splitRatio).toBe(0.2);
  });

  it("何も無ければ既定になる", () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings("settings")).toEqual(DEFAULT_SETTINGS);
  });

  it("保存された値を活かす", () => {
    const settings = sanitizeSettings({ fontSize: 20, indentGuides: true });
    expect(settings.fontSize).toBe(20);
    expect(settings.indentGuides).toBe(true);
  });

  it("範囲の外に出た数値は丸める (捨てない)", () => {
    // 範囲を後から狭めたときに、触っていない設定が既定へ飛ばないようにする。
    expect(sanitizeSettings({ fontSize: 999 }).fontSize).toBe(48);
    expect(sanitizeSettings({ fontSize: 1 }).fontSize).toBe(10);
  });

  it("数値にならない値は既定へ倒す", () => {
    expect(sanitizeSettings({ fontSize: "20" }).fontSize).toBe(
      DEFAULT_SETTINGS.fontSize
    );
    expect(sanitizeSettings({ fontSize: Number.NaN }).fontSize).toBe(
      DEFAULT_SETTINGS.fontSize
    );
    expect(
      sanitizeSettings({ fontSize: Number.POSITIVE_INFINITY }).fontSize
    ).toBe(DEFAULT_SETTINGS.fontSize);
  });

  it("知らない選択肢は既定へ倒す", () => {
    expect(sanitizeSettings({ wordWrap: "on" }).wordWrap).toBe("on");
    expect(sanitizeSettings({ wordWrap: "bounded" }).wordWrap).toBe(
      DEFAULT_SETTINGS.wordWrap
    );
    expect(sanitizeSettings({ editorTheme: "light" }).editorTheme).toBe(
      DEFAULT_SETTINGS.editorTheme
    );
  });

  it("色は #rrggbb だけを受ける", () => {
    expect(sanitizeSettings({ cursorColor: "#FF00AA" }).cursorColor).toBe(
      "#ff00aa"
    );
    for (const invalid of ["#fff", "red", "rgb(255 0 0)", "#12345g"]) {
      expect(sanitizeSettings({ cursorColor: invalid }).cursorColor).toBe(
        DEFAULT_SETTINGS.cursorColor
      );
    }
  });

  /**
   * 既定の書体を変えたときの引き継ぎ。
   *
   * 設定は書いた時点の値をそのまま持つので、これが無いと**一度でも開いた人には
   * 古い書体が残り続ける**。既定を変えた意味がその人にだけ届かない。
   */
  it("前の既定のままの書体は今の既定へ引き継ぐ (触った値はそのまま)", () => {
    expect(
      sanitizeSettings({
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      }).fontFamily
    ).toBe(DEFAULT_SETTINGS.fontFamily);
    expect(
      sanitizeSettings({
        fontFamily:
          '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
      }).fontFamily
    ).toBe(DEFAULT_SETTINGS.fontFamily);

    // 自分で選んだ書体は動かさない。前の既定を含んでいても、同じでなければ別物。
    expect(sanitizeSettings({ fontFamily: "Menlo" }).fontFamily).toBe("Menlo");
    expect(
      sanitizeSettings({ fontFamily: "Iosevka, ui-monospace, monospace" })
        .fontFamily
    ).toBe("Iosevka, ui-monospace, monospace");
  });

  it("フォント名は前後の空白を落とし、空や長すぎるものは既定へ倒す", () => {
    expect(sanitizeSettings({ fontFamily: "  Menlo  " }).fontFamily).toBe(
      "Menlo"
    );
    expect(sanitizeSettings({ fontFamily: "   " }).fontFamily).toBe(
      DEFAULT_SETTINGS.fontFamily
    );
    expect(sanitizeSettings({ fontFamily: "a".repeat(257) }).fontFamily).toBe(
      DEFAULT_SETTINGS.fontFamily
    );
  });

  it("壊れているキーだけを既定へ倒し、他は残す", () => {
    // 1 項目の不整合で設定 1 式が失われると、調整し直しになる。
    const settings = sanitizeSettings({
      fontSize: 22,
      cursorColor: "まっしろ",
      wordWrap: "off",
    });
    expect(settings.fontSize).toBe(22);
    expect(settings.wordWrap).toBe("off");
    expect(settings.cursorColor).toBe(DEFAULT_SETTINGS.cursorColor);
  });

  /**
   * 公開範囲だけは**作品の作られ方**を決める (#87 の段階 5)。
   *
   * 他の項目は壊れても見た目が既定に戻るだけだが、これは Gist が public として
   * 作られるか secret として作られるかを左右し、作った後は変えられない
   * (ADR 0010)。倒れる先を名指しで固定しておく。
   */
  it("公開範囲は保存された値を活かし、知らない値は既定へ倒す", () => {
    // 既定は限定公開。ギャラリーに載るのは本人が公開を選んだときだけ。
    expect(DEFAULT_SETTINGS.defaultVisibility).toBe("unlisted");
    expect(
      sanitizeSettings({ defaultVisibility: "public" }).defaultVisibility
    ).toBe("public");
    // `private` は p5stage に無い (要件 3.4)。知らない値は既定 (限定公開) へ。
    expect(
      sanitizeSettings({ defaultVisibility: "private" }).defaultVisibility
    ).toBe("unlisted");
  });

  /**
   * ライセンスも**作品の作られ方**を決める (#289 / ADR 0044 の決定 2)。外へ出ていく
   * Gist の `LICENSE` になるので、壊れた値は既定 (CC BY-SA 4.0) へ倒し、未指定には
   * しない (新しい作品に未指定を選ばせない — 決定 5)。
   */
  it("ライセンスは保存された値を活かし、知らない値・未指定は既定へ倒す", () => {
    expect(DEFAULT_SETTINGS.defaultLicense).toBe("CC-BY-SA-4.0");
    expect(sanitizeSettings({ defaultLicense: "MIT" }).defaultLicense).toBe(
      "MIT"
    );
    for (const value of ["GPL-3.0", "cc-by-sa-4.0", null, ""]) {
      expect(sanitizeSettings({ defaultLicense: value }).defaultLicense).toBe(
        "CC-BY-SA-4.0"
      );
    }
  });

  it("選べるライセンスは 5 つで、どれも表示名を持つ", () => {
    const options = SETTING_DEFS.defaultLicense.options;
    expect(options.map((option) => option.value).sort()).toEqual(
      [...LICENSES].sort()
    );
    for (const option of options) expect(option.label).not.toBe("");
  });

  it("ライセンスは BY-SA・BY・CC0 を前に出し、NC-SA と MIT を「その他」にまとめる (#395)", () => {
    const options = SETTING_DEFS.defaultLicense.options;
    expect(
      options.map((option) => [option.value, option.group ?? null])
    ).toEqual([
      ["CC-BY-SA-4.0", null],
      ["CC-BY-4.0", null],
      ["CC0-1.0", null],
      ["CC-BY-NC-SA-4.0", "その他"],
      ["MIT", "その他"],
    ]);
  });

  it("知らないキーは持ち込まない", () => {
    const settings = sanitizeSettings({ evil: "x", fontSize: 16 });
    expect(Object.keys(settings).sort()).toEqual(
      Object.keys(SETTING_DEFS).sort()
    );
  });
});

describe("withSetting", () => {
  it("1 項目だけ差し替えた設定を返す (元は変えない)", () => {
    const next = withSetting(DEFAULT_SETTINGS, "fontSize", 24);
    expect(next.fontSize).toBe(24);
    expect(next.fontFamily).toBe(DEFAULT_SETTINGS.fontFamily);
    expect(DEFAULT_SETTINGS.fontSize).not.toBe(24);
  });
});
