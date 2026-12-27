/**
 * 片方の言語だけの文言を落とす規則 (#1328)。実際の `eslint.config.js` に通すので、対象から外した
 * ファイルの一覧もここで効いている。
 */
import { ESLint } from "eslint";
import { expect, it } from "vitest";

const eslint = new ESLint();
async function violations(file: string, code: string) {
  const [result] = await eslint.lintText(code, {
    filePath: "apps/web/src/" + file,
  });
  return result!.messages
    .filter(({ ruleId }) => ruleId === "p5stage/both-languages")
    .map(({ messageId }) => messageId);
}

const PAGE = "pages/test.astro";
const SCRIPT = "scripts/sketch/test.ts";
const DICTIONARY = "lib/i18n/test.ts";

it.each([
  ["日本語の地の文", PAGE, "<p>保存しました</p>", "japanese"],
  ["英語の地の文", PAGE, "<p>Saved</p>", "english"],
  ["日本語の属性", PAGE, '<button aria-label="閉じる" />', "japanese"],
  ["英語の属性", PAGE, '<button aria-label="Close" />', "english"],
  ["式で書いた英語の属性", PAGE, '<img alt={"Preview"} />', "english"],
  [
    "ページのスクリプトの英語",
    PAGE,
    '<script>\ndocument.body.title = "Close";\n</script>',
    "english",
  ],
  ["DOM に書く日本語", SCRIPT, 'el.textContent = "保存中";', "japanese"],
  ["DOM に書く英語", SCRIPT, 'el.textContent = "Saving";', "english"],
  ["DOM に書く英語 (式を挟む)", SCRIPT, "el.title = `Open ${x}`;", "english"],
  [
    "setAttribute の英語",
    SCRIPT,
    'el.setAttribute("aria-label", "Close");',
    "english",
  ],
  ["変数に入れた日本語", SCRIPT, 'export const a = "保存中";', "japanese"],
  [
    "言語によらない分岐の日本語",
    SCRIPT,
    'export const a = saved ? "保存済み" : "";',
    "japanese",
  ],
  [
    "画面のスクリプトで符号と並べた日本語",
    SCRIPT,
    'export const a = { ok: false, message: "失敗" };',
    "japanese",
  ],
  [
    "英語の側の日本語",
    DICTIONARY,
    'defineMessages({ a: "保存" }, { a: "保存" });',
    "swapped",
  ],
  [
    "日本語の側の英文",
    DICTIONARY,
    'defineMessages({ a: "Save it first" }, { a: "Save it first" });',
    "swapped",
  ],
  [
    "組の英語の側の日本語",
    SCRIPT,
    'export const a = { en: "保存", ja: "保存" };',
    "swapped",
  ],
  ["サイトの画面へのリンク", SCRIPT, 'link.href = "/edit";', "link"],
  ["パスを組む関数", SCRIPT, "link.href = userPath(login);", "link"],
  ["パスの後ろに足す", SCRIPT, "link.href = `${userPath(a)}#x`;", "link"],
  ["パスの定数", SCRIPT, "location.assign(LIKES_PATH);", "link"],
  ["別の窓", SCRIPT, "window.open(sketchPermalink(id));", "link"],
  [
    "言語を省ける引数",
    "lib/test.ts",
    'export const f = (locale: Locale = "ja") => locale;',
    "fallback",
  ],
])("落とす: %s", async (_name, file, code, expected) => {
  expect(await violations(file, code)).toContain(expected);
});

it.each([
  [
    "辞書",
    DICTIONARY,
    'defineMessages({ a: "Save it first", b: (n) => `${n} left` }, { a: "先に保存", b: (n) => `残り ${n}` });',
  ],
  ["両方の言語の組", SCRIPT, 'const a = { en: "Save", ja: "保存" };'],
  ["言語での分岐", SCRIPT, 'const a = locale === "en" ? "Save" : "保存";'],
  ["訳さない名前", PAGE, "<p>p5stage — GitHub</p>"],
  [
    "日本語の側の名前",
    DICTIONARY,
    'defineMessages({ a: "Cast" }, { a: "Cast" });',
  ],
  ["コード", PAGE, "<code><span>function</span></code>"],
  ["辞書から出す", PAGE, "<p title={t.close}>{t.saved}</p>"],
  ["ログと例外", SCRIPT, 'console.error("失敗"); throw new Error("無い");'],
  [
    "API の応答の文",
    "lib/test.ts",
    'const a = { ok: false, message: "失敗" }; jsonError(404, "x", "無い");',
  ],
  ["運営者の画面", "pages/admin/test.astro", "<p>通報</p>"],
  ["言語を付けたリンク", SCRIPT, 'link.href = pagePath("/edit");'],
  ["API と外へのリンク", SCRIPT, 'a.href = "/api/x"; b.href = "https://x.y/";'],
])("通す: %s", async (_name, file, code) => {
  expect(await violations(file, code)).toEqual([]);
});
