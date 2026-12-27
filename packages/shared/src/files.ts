/**
 * スケッチのファイル構成。
 *
 * 正本が Gist になる (ADR 0002) ため、その制約をそのまま型と検証に持ち込む。
 * フォルダは無いフラット構成で、1 ファイルは 1MB 未満、1 スケッチ 300 ファイルまで
 * (docs/requirements.md 6)。エディタ・ランナー・将来の Gist クライアントが
 * 同じ判断をするよう、検証はここに集約する。
 */

import type { Localized, LocalizedLanguage } from "./localized";

/** ファイル名 → 内容。フォルダは無い。 */
export type SketchFiles = Readonly<Record<string, string>>;

/** 実行の起点。ランナーはこのファイルを HTML として読む。 */
export const ENTRY_FILE = "index.html";

/** 新規スケッチが既定で持つファイル。 */
export const DEFAULT_FILE_NAMES = [ENTRY_FILE, "style.css", "sketch.js"];

/** 1 スケッチのファイル数上限 (Gist の制約)。 */
export const MAX_FILE_COUNT = 300;

/**
 * 作品のライセンスを書くファイル (#289 / ADR 0044 の決定 3)。
 *
 * p5stage が保存のたびに Gist へ書き、読み出しでは作品のファイルから外す
 * (`apps/web` の `parseGistContent`)。作者が直接編集できるファイルにしない — 正本は
 * D1 の `sketches.license` で、Gist の `LICENSE` はそのコピー。
 */
export const LICENSE_FILE = "LICENSE";

/**
 * 作品名を名前に持つファイル (タイトルファイル) の接頭辞 (#303 / ADR 0046)。
 *
 * gist.github.com の一覧とページは「ASCII 順で先頭のファイル名」を見出しにする。
 * `!` (0x21) は空白を除いてファイル名に使える最も前の文字で、`LICENSE`・数字・英大文字・
 * `_` で始まるファイルのどれにも勝つ (実測は #303)。
 */
export const TITLE_FILE_PREFIX = "!";

/**
 * タイトルファイルの 1 行目に置く目印 (#303 / ADR 0046)。
 *
 * p5stage のタイトルファイルかどうかは**名前ではなくこの目印で**見分ける。取り込んだ
 * Gist に作者自身の `!notes.md` があっても、作品のファイルとして残し、改名のときに
 * 誤って消さないため。
 */
export const TITLE_FILE_MARKER = "<!-- p5stage:title -->";

/** 中身が p5stage のタイトルファイルか (1 行目が目印か)。 */
export function isTitleFileContent(content: string): boolean {
  const firstLine = content.split("\n", 1)[0] ?? "";
  return firstLine.trimEnd() === TITLE_FILE_MARKER;
}

/**
 * 利用者が持てるファイル数の上限。`LICENSE` とタイトルファイルの 2 ファイル分を空けてある。
 *
 * Gist API が 1 回の読み出しで返すファイルは 300 まで。利用者のファイルで 300 を
 * 埋めると、p5stage が足すファイルと合わせて読み出しからあふれる。
 */
export const MAX_USER_FILE_COUNT = MAX_FILE_COUNT - 2;

/**
 * p5stage が予約していて、利用者のファイルには使えない名前か。**ちょうど `LICENSE`**
 * (大文字小文字を区別する) と、**`!` で始まる名前** (タイトルファイル — ADR 0046)。
 *
 * `!` 始まりを丸ごと予約するのは、作者が `!!!.js` のような名前を作るとタイトルファイルより
 * 前に並び、Gist の見出しを奪うため。予約より前から Gist にある `!` 始まりのファイルは
 * 作者のファイルとして読み・保存できる (断るのは足す・名前を変える経路だけ)。
 *
 * `license` や `LICENSE.md` は予約しない。この仕組みより前の Gist に作者がそういう
 * ファイルを置いていることがあり、予約すると保存のたびに断られるようになる。Gist の
 * ファイル名は大文字小文字を区別するので、`LICENSE` とは別のファイルとして共存できる。
 *
 * **`fileNameError` には入れない。** あちらは R2 のコピー・下書き・実行環境との通信
 * (`parseSketchFiles`) の検証にも通っていて、予約名を含む過去のコピーや下書きが丸ごと
 * 読めなくなる。断るのは利用者がファイルを足す・名前を変える・保存する経路だけ。
 */
export function isReservedFileName(name: string): boolean {
  return name === LICENSE_FILE || name.startsWith(TITLE_FILE_PREFIX);
}

/**
 * 1 ファイルのバイト数上限。
 * Gist API は 1MB を超えると truncated を返すため、超える前にサービス側で弾く。
 */
export const MAX_FILE_BYTES = 1_000_000;

/** ファイル名の長さ上限。 */
const MAX_FILE_NAME_LENGTH = 255;

/** 制御文字 (C0 と DEL) を含むか。ファイル名に紛れ込むと表示も比較も壊れる。 */
function hasControlChar(name: string): boolean {
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * ファイル名が使えない理由。使えるなら null。
 *
 * フラット構成なので区切り文字を含む名前は受け付けない。前後の空白を許すと
 * 「見た目が同じ別ファイル」ができてしまうため、トリム済みであることも求める。
 *
 * 真偽値ではなく理由を返すのは、エディタのリネーム UI が入力中の名前について
 * 「なぜ駄目か」をそのまま表示できるようにするため。
 */
export function fileNameError(
  name: string,
  locale: LocalizedLanguage
): string | null {
  const reason = fileNameProblem(name);
  return reason === null ? null : reason[locale];
}

function fileNameProblem(name: string): Localized | null {
  if (name.length === 0) {
    return { en: "Enter a file name", ja: "ファイル名を入力してください" };
  }
  if (name !== name.trim()) {
    return {
      en: "File names can't start or end with a space",
      ja: "ファイル名の前後に空白は使えません",
    };
  }
  if (name.length > MAX_FILE_NAME_LENGTH) {
    return {
      en: `Keep file names within ${MAX_FILE_NAME_LENGTH} characters`,
      ja: `ファイル名が長すぎます (${MAX_FILE_NAME_LENGTH} 文字まで)`,
    };
  }
  if (name === "." || name === "..") {
    return {
      en: `${name} can't be a file name`,
      ja: `${name} は名前として使えません`,
    };
  }
  if (name.includes("/") || name.includes("\\")) {
    return {
      en: "Folders aren't supported (no / or \\)",
      ja: "フォルダは作れません (/ と \\ は使えません)",
    };
  }
  if (hasControlChar(name)) {
    return {
      en: "The file name has a character that can't be used",
      ja: "ファイル名に使えない文字があります",
    };
  }
  return null;
}

/** ファイル名として使えるか。 */
export function isValidFileName(name: string): boolean {
  return fileNameError(name, "ja") === null;
}

/** 内容のバイト数 (UTF-8)。上限判定は文字数ではなくバイト数で行う。 */
export function fileByteLength(content: string): number {
  return new TextEncoder().encode(content).length;
}

/**
 * ファイル構成を検証し、違反の説明を返す。空配列なら妥当。
 *
 * 例外ではなく一覧を返すのは、エディタが複数の違反をまとめて表示できるようにするため。
 */
export function validateSketchFiles(files: SketchFiles): string[] {
  /* eslint-disable p5stage/both-languages -- API の応答の message に入る。英語は api-errors.ts が符号から出す */
  const errors: string[] = [];
  const names = Object.keys(files);

  if (names.length === 0) {
    errors.push("ファイルが 1 つもありません");
  }
  if (names.length > MAX_FILE_COUNT) {
    errors.push(
      `ファイル数が上限 (${MAX_FILE_COUNT}) を超えています: ${names.length}`
    );
  }
  if (!names.includes(ENTRY_FILE)) {
    errors.push(`${ENTRY_FILE} がありません`);
  }

  for (const name of names) {
    if (!isValidFileName(name)) {
      errors.push(`ファイル名が不正です: ${JSON.stringify(name)}`);
      continue;
    }
    const bytes = fileByteLength(files[name] ?? "");
    if (bytes > MAX_FILE_BYTES) {
      errors.push(
        `${name} が上限 (${MAX_FILE_BYTES} バイト) を超えています: ${bytes} バイト`
      );
    }
  }

  /* eslint-enable p5stage/both-languages */
  return errors;
}

/**
 * 素性の知れない値をファイル構成として読み取る。妥当でなければ null。
 *
 * postMessage の受信側 (信頼境界) で使うため構造の検証だけを行い、
 * サイズ超過のような「送る側が事前に気付くべき違反」は validateSketchFiles に任せる。
 */
export function parseSketchFiles(value: unknown): SketchFiles | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MAX_FILE_COUNT) return null;

  const files: Record<string, string> = {};
  for (const [name, content] of entries) {
    if (!isValidFileName(name)) return null;
    if (typeof content !== "string") return null;
    files[name] = content;
  }
  return files;
}
