// 画面の文言を片方の言語だけで書いていないかを見る ESLint の規則 (#1328 / ADR 0971)。
//
// なぜ要るか: `defineMessages` は型で英語と日本語をそろえさせるが、辞書を通さずに書いた文言には
// 効かない。ブラウザで足すリンクも、`pagePath` を忘れると `/ja/` のページから英語のページへ移る
// (#1326 で 3 か所見つかった)。どれも書いた人の画面では正しく見えるので、機械で見る。
//
// 落とすもの:
//
// - `japanese`: 辞書・`{ en, ja }`・言語での分岐のどれでもない所の日本語
// - `english`: テンプレートの地の文、読み上げや入力欄の属性、DOM の文字へ直に書いた英語
// - `swapped`: 英語の側に書いた日本語、日本語の側に書いた英語だけの文
// - `link`: ブラウザで組むサイトの画面へのリンクで、`pagePath` を通していないもの
// - `fallback`: 言語を省くと片方の言語になる引数 (呼び出し側で渡し忘れても気付けない)
//
// 防げる範囲: 変数を経由して画面に出る英語と、関数を経由して作るリンクは追わない。開発者だけが見る
// 例外とログの文、API の応答の `message` (英語は `lib/i18n/api-errors.ts` が符号から出し、
// `test/api-errors.test.ts` が足し忘れを見る) は見ない。
// 片方だけでよい文は、理由を付けて `eslint-disable-next-line` で外す。ファイルごと外すものは
// `eslint.config.js` に理由ごとに並べてある。
//
// 設定: `server: true` を付けたファイルでは、`code`・`error`・`kind`・`ok`・`status` と並べた `message` と
// `reason` も API の応答の文とみなす。画面を組むファイルには付けない。

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

/** 訳さない名前。どちらの言語でもこのまま出す。 */
const NAMES =
  /p5stage|p5\.js|\bp5\b|\bcast\b|@login|\bEsc\b|\b404 Not Found\b|LGPL-[\d.]+|GitHub(?: Sponsors)?|Gists?|YouTube|Vimeo|Markdown|CC BY(?:-SA)? [\d.]+|CC0|MIDI|GLB|URL|[\w-]+\.(?:js|ts|json|html|css|org|com)\b/gi;

/** 訳さない名前を除いても、2 文字以上の英単語が残るか。 */
const hasEnglish = (text) =>
  !JAPANESE.test(text) &&
  // ロゴは「p5」と「stage」に分けて組む。
  text.trim() !== "stage" &&
  /[A-Za-z]{2,}/.test(text.replace(/&\w+;/g, " ").replace(NAMES, " "));

/** 文と言えるだけの英語か。1、2 語の名前 (「Cast」など) は日本語の側にも書く。 */
const isEnglishSentence = (text) =>
  hasEnglish(text) &&
  (text.replace(NAMES, " ").match(/[A-Za-z]{2,}/g) ?? []).length >= 3;

const TEXT_ATTRIBUTES = new Set([
  "alt",
  "aria-description",
  "aria-label",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "placeholder",
  "title",
]);
const TEXT_PROPERTIES = new Set([
  "alt",
  "ariaDescription",
  "ariaLabel",
  "innerText",
  "placeholder",
  "textContent",
  "title",
]);
/** 中身が文章でない要素。 */
const RAW_ELEMENTS = new Set(["code", "kbd", "pre", "script", "style"]);

/** 応答の文と並ぶ項目。 */
const RESPONSE_KEYS = new Set(["code", "error", "kind", "ok", "status"]);

const keyName = (property) =>
  property?.type === "Property" && !property.computed
    ? (property.key.name ?? property.key.value)
    : undefined;

const calleeName = (node) =>
  node.callee?.type === "MemberExpression"
    ? node.callee.property.name
    : node.callee?.name;

/** 中身が文章でない要素の中か。 */
function isRaw(node) {
  for (let at = node.parent; at; at = at.parent)
    if (
      at.type === "JSXElement" &&
      RAW_ELEMENTS.has(at.openingElement.name.name)
    )
      return true;
  return false;
}

/** 文字列・テンプレート・テンプレートの地の文の文字。 */
function textOf(node) {
  if (node?.type === "Literal")
    return typeof node.value === "string" ? node.value : "";
  if (node?.type === "TemplateElement") return node.value.cooked ?? "";
  if (node?.type === "TemplateLiteral")
    return node.quasis.map((part) => part.value.cooked ?? "").join(" ");
  if (node?.type === "JSXText") return node.value;
  return "";
}

/** `locale === "en"` のような、言語で分ける条件か。 */
function asksLocale(test, source) {
  return /\b(?:locale|pageLocale|language|en|ja)\b/i.test(source.getText(test));
}

/**
 * 文言が、どちらの言語の側に書いてあるか。両方の言語を並べて書く所でなければ null、画面に出ない文なら
 * "hidden"。
 */
function sideOf(node, source, server) {
  for (let child = node, parent = node.parent; parent;) {
    if (parent.type === "CallExpression") {
      const name = calleeName(parent);
      if (name === "defineMessages") {
        const index = parent.arguments.indexOf(child);
        if (index === 0) return "en";
        if (index === 1) return "ja";
      }
      if (name === "jsonError") return "hidden";
      if (parent.callee.object?.name === "console") return "hidden";
    }
    if (parent.type === "Property" && parent.value === child) {
      const name = keyName(parent);
      const other = { en: "ja", ja: "en" }[name];
      if (
        other !== undefined &&
        parent.parent.properties.some((property) => keyName(property) === other)
      )
        return name;
      if (
        server &&
        (name === "message" || name === "reason") &&
        parent.parent.properties.some((property) =>
          RESPONSE_KEYS.has(keyName(property))
        )
      )
        return "hidden";
    }
    if (
      parent.type === "ConditionalExpression" &&
      parent.test !== child &&
      asksLocale(parent.test, source)
    )
      return "branch";
    if (
      parent.type === "ThrowStatement" ||
      (parent.type === "NewExpression" &&
        /Error$/.test(parent.callee.name ?? "")) ||
      (parent.type === "CallExpression" && parent.callee.type === "Super")
    )
      return "hidden";
    child = parent;
    parent = parent.parent;
  }
  return null;
}

/** `/edit` のような、サイトの画面へのパスを直に組んでいる式か。 */
function isSitePath(node) {
  if (node?.type === "Literal") return /^\/(?!\/|api\/)/.test(textOf(node));
  if (node?.type === "TemplateLiteral")
    return (
      /^\/(?!\/|api\/)/.test(node.quasis[0].value.cooked ?? "") ||
      (node.quasis[0].value.raw === "" && isSitePath(node.expressions[0]))
    );
  if (node?.type === "BinaryExpression") return isSitePath(node.left);
  if (node?.type === "Identifier") return /_PATH$/.test(node.name);
  return (
    node?.type === "CallExpression" &&
    /(?:Path|Permalink)$/.test(node.callee.name ?? "") &&
    node.callee.name !== "pagePath"
  );
}

const LOCATIONS = /^(?:(?:window|document|globalThis)\.)?location$/;

/** @type {import("eslint").Rule.RuleModule} */
export const bothLanguages = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { server: { type: "boolean" } },
        additionalProperties: false,
      },
    ],
    messages: {
      japanese:
        "日本語だけの文言。defineMessages か { en, ja } で英語と並べて書く (ADR 0971)",
      english:
        "英語だけの文言。defineMessages か { en, ja } で日本語と並べて書く (ADR 0971)",
      swapped: "{{ side }} の側に、もう片方の言語の文が書いてある (ADR 0971)",
      link: "scripts/ui/page-locale.ts の pagePath を通す。通さないと /ja/ のページから英語のページへ移る (ADR 0971)",
      fallback:
        "言語を省けないようにする。渡し忘れると、片方の言語のまま画面に出る (ADR 0971)",
    },
  },
  create(context) {
    const source = context.sourceCode;
    const server = context.options[0]?.server === true;

    function checkText(node) {
      const text = textOf(node);
      const japanese = JAPANESE.test(text);
      if (!japanese && !isEnglishSentence(text)) return;
      const side = sideOf(node, source, server);
      if (japanese && side === null)
        context.report({ node, messageId: "japanese" });
      else if (japanese ? side === "en" : side === "ja")
        context.report({ node, messageId: "swapped", data: { side } });
    }

    /** 画面に出ると分かっている所へ、直に書いた英語。 */
    function checkShown(node) {
      if (node?.type === "JSXExpressionContainer") node = node.expression;
      if (hasEnglish(textOf(node)) && sideOf(node, source, server) === null)
        context.report({ node, messageId: "english" });
    }

    function checkLink(node) {
      if (isSitePath(node)) context.report({ node, messageId: "link" });
    }

    return {
      Literal: checkText,
      TemplateElement: checkText,
      JSXText(node) {
        if (isRaw(node)) return;
        checkText(node);
        checkShown(node);
      },
      JSXAttribute(node) {
        if (TEXT_ATTRIBUTES.has(source.getText(node.name)))
          checkShown(node.value);
      },
      AssignmentExpression(node) {
        const { left, right } = node;
        if (left.type !== "MemberExpression") return;
        if (TEXT_PROPERTIES.has(left.property.name)) checkShown(right);
        if (left.property.name === "href") checkLink(right);
      },
      CallExpression(node) {
        const [first, second] = node.arguments;
        const name = calleeName(node);
        if (name === "setAttribute") {
          if (TEXT_ATTRIBUTES.has(textOf(first))) checkShown(second);
          if (textOf(first) === "href") checkLink(second);
        }
        const target = node.callee.object && source.getText(node.callee.object);
        if (
          (name === "open" && target === "window") ||
          (/^(?:assign|replace)$/.test(name) && LOCATIONS.test(target))
        )
          checkLink(first);
      },
      AssignmentPattern(node) {
        if (/locale$/i.test(node.left.name ?? "") && textOf(node.right) !== "")
          context.report({ node, messageId: "fallback" });
      },
    };
  },
};
