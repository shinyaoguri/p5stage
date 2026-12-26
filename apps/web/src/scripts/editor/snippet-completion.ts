/**
 * p5.js のスニペット (Issue #194)。`setup` / `draw` / `mousePressed` などの骨組みと、
 * クラス定義・`for` のループを、補完の候補として出すための一覧と読み取り。
 *
 * `mousePressed` という**名前**は言語サービスが型定義から出す (ADR 0021)。足りないのは
 * その先 — `function mousePressed() { }` と書けば p5 が呼んでくれる、という形のほうで、
 * 初学者はそこで手が止まる。
 *
 * ここにあるのは副作用の無い判定だけで、Monaco には触れない (候補として登録するのは
 * snippet-completion-source.ts)。見るのは 2 つ。
 *
 * - **どこで出すか**。カーソルの手前を読んで、文の頭にいるか・関数の外にいるか
 * - **何を出すか**。その場所で意味のあるものだけ。p5 が呼ぶ関数の骨組みは、
 *   まだ書かれていないものに限る
 *
 * 判定は**出さない側に倒してある**。型定義の候補は名前を打つたびに出るもので、
 * スニペットが場違いなところに混ざると、そちらを選ぶ邪魔になる。
 */

import type { Localized } from "@p5stage/shared";

/**
 * スニペットの役回り。出す場所と並べ方がこれで決まる。
 *
 * - `entry-point`: p5 が呼ぶ関数 (`setup`・`mousePressed` など) の骨組み。関数の外で、
 *   まだ定義されていないときにだけ出し、型定義の候補より先に並べる
 * - `declaration`: 関数の外に書く宣言 (クラス)
 * - `statement`: 文の頭ならどこでも (ループ)。関数の中でも出すが、クラスの本体や
 *   オブジェクトリテラルの中 (文を書く場所ではない) には出さない
 */
export type SnippetRole = "entry-point" | "declaration" | "statement";

/** スニペット 1 つ。 */
export interface Snippet {
  /**
   * 候補の名前。打った文字はこれと照らされる。
   *
   * `entry-point` では、骨組みが定義する関数の名前でもある。
   */
  readonly label: string;
  readonly role: SnippetRole;
  /** リストの中で名前の横に出す、短い説明。 */
  readonly description: Localized;
  /**
   * 挿入する本文を 1 行ずつ。Monaco のスニペットの書式で書く。
   *
   * - `${1:i}` は 1 つ目のタブストップで、`i` が入った状態で選ばれる。同じ番号は
   *   一緒に書き換わる
   * - `$0` は Tab を押し切った後にカーソルが止まる場所。**1 つだけ置く**
   * - 字下げはタブ 1 つで 1 段。Monaco が、その作品のタブ幅と、挿入する行の字下げに
   *   合わせて直す
   */
  readonly body: readonly string[];
}

/**
 * 出すスニペットの一覧。**ここ 1 か所にだけ置く。**
 *
 * 少数に絞ってある。p5 が呼ぶ関数は p5 2 系に 16 個あるが (`node_modules/p5` の
 * `types/global.d.ts`)、並べるのは入門の教材でまず書くものだけ。足すときは、打つ
 * 頭文字が同じもの (`mouse…`) が一度に並ぶことを勘定に入れる。
 *
 * 中身は **p5 2 系 (ADR 0030) で動く書き方**にする。
 *
 * - `preload` は載せない。2 系で廃止され、書いても呼ばれない (読み込みは
 *   `async function setup()` の中で `await loadImage(...)`)
 * - `touchStarted` / `touchMoved` / `touchEnded` は載せない。2 系はポインタイベントに
 *   統一され、タッチでも `mousePressed` などが呼ばれる (型定義にも無い)
 *
 * 載せた名前が p5 の呼ぶ関数であり続けることは、test/snippet-completion.test.ts が
 * 手元の p5 の型定義と突き合わせて見る (p5 の版が上がって消えたら落ちる)。
 */
export const SNIPPETS: readonly Snippet[] = [
  {
    label: "setup",
    role: "entry-point",
    description: {
      en: "Runs once at the start",
      ja: "最初に 1 回だけ呼ばれる",
    },
    // キャンバスの大きさは既定のテンプレート (packages/shared の defaults.ts) と揃える。
    body: [
      "function setup() {",
      "\tcreateCanvas(windowWidth, windowHeight);",
      "\t$0",
      "}",
    ],
  },
  {
    label: "draw",
    role: "entry-point",
    description: { en: "Runs every frame", ja: "毎フレーム呼ばれる" },
    body: ["function draw() {", "\t$0", "}"],
  },
  {
    label: "mousePressed",
    role: "entry-point",
    description: {
      en: "When a mouse button is pressed",
      ja: "マウスのボタンを押したとき",
    },
    body: ["function mousePressed() {", "\t$0", "}"],
  },
  {
    label: "mouseDragged",
    role: "entry-point",
    description: {
      en: "When the mouse is dragged",
      ja: "ボタンを押したまま動かしたとき",
    },
    body: ["function mouseDragged() {", "\t$0", "}"],
  },
  {
    label: "mouseReleased",
    role: "entry-point",
    description: {
      en: "When a mouse button is released",
      ja: "マウスのボタンを離したとき",
    },
    body: ["function mouseReleased() {", "\t$0", "}"],
  },
  {
    label: "keyPressed",
    role: "entry-point",
    description: { en: "When a key is pressed", ja: "キーを押したとき" },
    body: ["function keyPressed() {", "\t$0", "}"],
  },
  {
    label: "windowResized",
    role: "entry-point",
    description: {
      en: "When the window is resized",
      ja: "ウィンドウの大きさが変わったとき",
    },
    // 本体はこの 1 行で足りていることが多い。`setup` のように空行を用意すると、
    // 何も足さなかったときに字下げだけの行が残るので、カーソルは行末に置く。
    body: [
      "function windowResized() {",
      "\tresizeCanvas(windowWidth, windowHeight);$0",
      "}",
    ],
  },
  {
    label: "class",
    role: "declaration",
    description: { en: "Defines a class", ja: "クラスの定義" },
    body: ["class ${1:Name} {", "\tconstructor() {", "\t\t$0", "\t}", "}"],
  },
  {
    label: "for",
    role: "statement",
    description: {
      en: "Repeats a set number of times",
      ja: "回数を決めた繰り返し",
    },
    body: ["for (let ${1:i} = 0; ${1:i} < ${2:10}; ${1:i}++) {", "\t$0", "}"],
  },
];

/** スニペットの書式のまま、挿入する文字列にする。 */
export function snippetInsertText(snippet: Snippet): string {
  return snippet.body.join("\n");
}

/** タブストップ。`$0`・`${1}`・`${1:i}` の 3 つの形だけを使う。 */
const TAB_STOP = /\$(?:(\d+)|\{(\d+)(?::([^}]*))?\})/g;

/**
 * 挿入してすぐの姿 (タブストップに初期値が入った、ただのコード) にする。
 *
 * 候補を選ぶ前に見せる中身と、テストでの構文の検査に使う。字下げはタブのまま。
 */
export function snippetPlainText(snippet: Snippet): string {
  return snippetInsertText(snippet).replace(
    TAB_STOP,
    (_match, _bare, _braced, initial: string | undefined) => initial ?? ""
  );
}

/**
 * 開いたままの括弧。波括弧は、中に何を並べるかで 2 つに分ける。
 *
 * - `block`: 文を並べるブロック (関数の本体・`if` や `for` の本体)
 * - `members`: それ以外 (クラスの本体・オブジェクトリテラル・分割代入)。中は文の頭では
 *   ない
 */
export type OpenBracket = "block" | "members" | "(" | "[";

const CLOSING = new Set("})]");

/** この語の直後の `{` は、文を並べるブロック (`else {`)。手前に語の切れ目が要る。 */
const BLOCK_KEYWORD = /(?:^|[^\w$.])(?:else|do|try|finally)$/;

/** `BLOCK_KEYWORD` と照らすのに要る長さ (いちばん長い `finally` と、その手前の 1 文字)。 */
const BLOCK_KEYWORD_WINDOW = 8;

/**
 * `{` が、文を並べるブロックを開くか。手前の最後の 1 文字 (`lastIndex` の位置。無ければ
 * -1) と、その `{` のすぐ外側の括弧から決める。
 *
 * ブロックと読むのは、そう言い切れる形だけ。クラスの本体 (`class Ball {`) や
 * オブジェクトリテラル (`let o = {`・`foo({`・`return {`) をブロックと読むと、
 * メソッドの名前やキーを打つ場所に `for` の骨組みが出る (クラスの本体では言語サービスが
 * 何も出さないので、骨組みだけがリストに立つ)。
 */
function opensBlock(
  before: string,
  lastIndex: number,
  outer: OpenBracket | null
): boolean {
  // ファイルの頭。
  if (lastIndex === -1) return true;
  const last = before[lastIndex] as string;

  // `function draw() {`・`if (x) {`・メソッドの本体。裸のブロックは文の区切りの後ろ。
  if (last === ")" || last === ";" || last === "{" || last === "}") return true;
  // アロー関数の本体 (`() => {`)。
  if (last === ">") return before[lastIndex - 1] === "=";
  // `case 1: {` とラベル。オブジェクトリテラルの中の `key: {` は入れ子のオブジェクト。
  if (last === ":") return outer === null || outer === "block";

  return BLOCK_KEYWORD.test(
    before.slice(
      Math.max(0, lastIndex + 1 - BLOCK_KEYWORD_WINDOW),
      lastIndex + 1
    )
  );
}

/** コードの中での位置。 */
export interface CodePosition {
  /** 開いたままの括弧の数 (種類を問わない)。0 ならどの括弧の中でもない。 */
  readonly depth: number;
  /** すぐ外側の開いたままの括弧。どの括弧の中でもなければ null。 */
  readonly innermost: OpenBracket | null;
  /**
   * 手前にある最後の 1 文字 (空白とコメントは数えない。文字列は閉じの引用符で、
   * 閉じ忘れていれば打ち切った行の最後の文字)。何も無ければ null。
   */
  readonly last: string | null;
}

/**
 * ファイルの頭からカーソルまでを読んで、カーソルが括弧の何段目にいるか、すぐ外側が
 * どの括弧かを数える。**文字列・コメントの中にいるとき**と、**閉じ括弧が余っている
 * とき** (読み違えている) は null。
 *
 * 字下げだけでは関数の外か中かを決められない。関数の中の空行にカーソルを置くと
 * 行頭 (字下げなし) に立つので、そこで `mouse` と打つと関数の外と見分けが付かない。
 *
 * 言語サービスの構文木までは引かない (候補を出すたびにワーカーへの問い合わせが要る)。
 * 文字列とコメントを読み飛ばして括弧を数えるだけで、**正規表現リテラルは読まない**。
 * `/[{]/` のような括弧を含む正規表現があると数え違える。開きが余る側 (= 関数の中と
 * 読む側) ならスニペットが出ないだけで済み、閉じが余る側 (関数の中を外と読む側) は
 * `snippetContext` が字下げも見て検出する。
 */
export function codePositionAt(before: string): CodePosition | null {
  const open: OpenBracket[] = [];
  /** 手前の最後の 1 文字の位置。まだ無ければ -1。 */
  let lastIndex = -1;

  for (let index = 0; index < before.length; index += 1) {
    const char = before[index] as string;

    if (char === '"' || char === "'" || char === "`") {
      const end = endOfString(before, index);
      if (end === -1) return null;
      index = end;
      lastIndex = end;
      continue;
    }

    if (char === "/") {
      const next = before[index + 1];
      if (next === "/") {
        const end = before.indexOf("\n", index + 2);
        // 行コメントが改行まで来ていない = カーソルはコメントの中。
        if (end === -1) return null;
        index = end;
        continue;
      }
      if (next === "*") {
        const end = before.indexOf("*/", index + 2);
        if (end === -1) return null;
        index = end + 1;
        continue;
      }
    }

    if (char === "{") {
      const outer = open.at(-1) ?? null;
      open.push(opensBlock(before, lastIndex, outer) ? "block" : "members");
    } else if (char === "(" || char === "[") {
      open.push(char);
    } else if (CLOSING.has(char)) {
      // 対になる開きかどうかまでは見ない (書いている途中のコードは食い違っている)。
      // 開きが 1 つも無いのに閉じたときだけ、読み違えとして諦める。
      if (open.pop() === undefined) return null;
    }

    if (char.trim() !== "") lastIndex = index;
  }

  return {
    depth: open.length,
    innermost: open.at(-1) ?? null,
    last: before[lastIndex] ?? null,
  };
}

/**
 * `start` の引用符で始まる文字列が終わる位置 (閉じの引用符)。終わる前に `text` が
 * 尽きたら -1 (= カーソルは文字列の中)。
 *
 * `"` と `'` の文字列は行をまたがない。閉じ忘れた引用符 1 つで、その後ろのファイル
 * 全部を文字列と読まないよう、改行で打ち切る (返すのは改行の手前)。テンプレートは
 * 行をまたぐ。中の `${ }` は追わず、次のバッククォートまでを 1 つの文字列と読む。
 */
function endOfString(text: string, start: number): number {
  const quote = text[start];

  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    // エスケープされた次の 1 文字は、引用符でも閉じにならない。
    if (char === "\\") index += 1;
    else if (char === quote) return index;
    else if (char === "\n" && quote !== "`") return index - 1;
  }
  return -1;
}

/** スニペットを出せる場所。位置は**行頭から数えた文字数** (0 始まり)。 */
export interface SnippetContext {
  /** 打っている単語が始まる位置。候補を選ぶと、ここからカーソルまでが置き換わる。 */
  readonly start: number;
  /** 関数の外 (どの括弧の中でもなく、字下げも無い) か。 */
  readonly topLevel: boolean;
}

/** その行の、カーソルより前。字下げと、打っている途中の単語だけでできているか。 */
const LINE_START_WORD = /^([ \t]*)([A-Za-z]*)$/;

/**
 * 前の行がこの文字で終わっていたら、文はまだ続いている (`let f =` で改行した次の行)。
 *
 * Monaco はこの続きの行を字下げしないので、字下げからは見分けられない。
 * `:` は入れない (`case 1:` の次は文の頭)。`i++` で終わる行 (セミコロンを打たない
 * 書き方) の次も続きと読んでしまうが、出ない側に倒れるだけ。
 */
const CONTINUES_STATEMENT = new Set("=+-*/%,.?&|<>!~^");

/**
 * カーソルが「スニペットを出してよい文の頭」にいるかを判定する。いなければ null。
 *
 * 出すのは、**その行に打っている途中の単語しか無い**とき。骨組みは複数行を挿入する
 * ので、行の途中 (`let f = mouse`)・メンバアクセス (`this.for`)・同じ行に続きがある
 * とき (`mouse|X + 1`) に出すと、選んだ結果が壊れたコードになる。前の行から式が
 * 続いているとき (引数の折り返し・`let f =` の次の行) も、文の頭ではないので出さない。
 *
 * @param before ファイルの頭からカーソルまで (括弧を数えるのに前の行も要る)
 * @param lineAfter その行の、カーソルより後ろ
 */
export function snippetContext(
  before: string,
  lineAfter: string
): SnippetContext | null {
  if (lineAfter.trim() !== "") return null;

  const lineBefore = before.slice(before.lastIndexOf("\n") + 1);
  const match = LINE_START_WORD.exec(lineBefore);
  if (match === null) return null;
  const indent = match[1] ?? "";

  // 読むのは行の頭まで。その先は字下げと打っている途中の単語で、位置を動かさない
  // (含めると、単語の末尾が「手前の最後の 1 文字」になる)。
  const position = codePositionAt(
    before.slice(0, before.length - lineBefore.length)
  );
  // 文字列・コメントの中。
  if (position === null) return null;
  // 文を並べる場所は、括弧の外か、ブロックの中だけ。引数や配列を折り返した途中
  // (`foo(` の次の行)・クラスの本体・オブジェクトリテラルの中は、文の頭ではない。
  if (position.innermost !== null && position.innermost !== "block") {
    return null;
  }
  if (position.last !== null && CONTINUES_STATEMENT.has(position.last)) {
    return null;
  }

  return {
    start: indent.length,
    // 括弧の外でも字下げがあれば、関数の外とは見なさない。括弧を数え違えたときの
    // 保険で、関数の外のコードを字下げして書くことはまず無い。
    topLevel: position.depth === 0 && indent === "",
  };
}

/**
 * そのソースが、その名前の関数を既に定義しているか。
 *
 * `function draw() {` のほか、`const draw = () => {` と `window.draw = ...` の形も
 * 定義と読む。**コメントや文字列の中にあっても定義と読む** (読み飛ばさない)。
 * コメントアウトした `// function draw() {` があると骨組みが出なくなるが、2 つ目の
 * `draw` を黙って足す (後ろが前を上書きする) よりは、出ない側に倒す。
 *
 * @param name 関数の名前。英字だけ (`SNIPPETS` の `label`)
 */
export function definesFunction(source: string, name: string): boolean {
  return new RegExp(
    [
      `\\bfunction\\s*\\*?\\s*${name}\\s*\\(`,
      `\\b(?:const|let|var)\\s+${name}\\b`,
      `\\b(?:window|globalThis)\\.${name}\\s*=(?!=)`,
    ].join("|")
  ).test(source);
}

/**
 * そのソースが p5 を instance mode (`new p5((p) => { ... })`) で使っているか。
 *
 * instance mode では、関数の外に `function setup() {` と書いても p5 は呼ばない
 * (`p.setup = () => {` と書く)。骨組みを出すと動かないコードを勧めることになる。
 */
export function usesInstanceMode(source: string): boolean {
  return /\bnew\s+p5\s*\(/.test(source);
}

/**
 * その場所で出すスニペットを、一覧の順のまま返す。
 *
 * **打ってある途中の文字では絞らない。** 絞り込みは Monaco の側が曖昧一致で行う。
 *
 * @param scripts 作品の JavaScript のファイルの中身 (書いているファイルも含む)。
 *   p5 が呼ぶ関数はファイルを跨いで 1 つなので、別のファイルに `function draw()` が
 *   あれば、ここでは出さない
 */
export function snippetsAt(
  context: SnippetContext,
  scripts: readonly string[]
): Snippet[] {
  const instanceMode = scripts.some(usesInstanceMode);

  return SNIPPETS.filter((snippet) => {
    if (snippet.role === "statement") return true;
    if (!context.topLevel) return false;
    if (snippet.role === "declaration") return true;

    return (
      !instanceMode &&
      !scripts.some((source) => definesFunction(source, snippet.label))
    );
  });
}
