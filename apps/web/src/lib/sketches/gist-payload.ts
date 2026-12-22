/**
 * Gist へ送る形を組み立てる純ロジック (Phase 2-3)。
 *
 * ネットワークに触る層 (`lib/github/gist.ts`) から「何を送るか」を分けてある。
 * 送る内容の判断 — 消えたファイルをどう伝えるか、Gist が受け付けない値をどこで弾くか —
 * は、応答の解釈より間違えやすく、そのわりに単体で確かめられるため。
 */

import {
  LICENSE_FILE,
  TITLE_FILE_MARKER,
  TITLE_FILE_PREFIX,
  type SketchFiles,
} from "@p5stage/shared";

import { aiInvolvementTitleLine, type AiInvolvement } from "./ai-involvement";
import { DEFAULT_TITLE, TITLE_MAX_LENGTH } from "./sketch";

/** Gist の files パラメータ。null を送ったファイルは Gist から削除される。 */
export type GistFilePayload = Readonly<
  Record<string, { content: string } | null>
>;

/** description に付ける目印。付ける側と剥がす側で形がずれないよう 1 か所に置く。 */
const DESCRIPTION_SUFFIX = " — p5stage";

/**
 * Gist の description。
 *
 * gist.github.com の一覧では見出しの下に小さく出るだけで、見出しはファイル名になる
 * (それはタイトルファイルが受け持つ — `titleFileName`)。それでも残すのは、取り込み
 * (`titleFromDescription`) が作品名をここから戻すため。
 */
export function gistDescription(title: string): string {
  return `${title}${DESCRIPTION_SUFFIX}`;
}

/**
 * description から作品名を復元する (取り込み — Phase 2-6)。
 *
 * 自分が付けた目印だけを剥がす。それ以外の description は**そのまま作品名にする** —
 * 他所で作られた Gist に p5stage の書式を期待しても仕方がないし、書いた本人には
 * その文字列が作品名として最も近い。
 *
 * 長すぎる値は弾かずに切る。取り込みは「相手の持ち物を受け入れる」操作なので、
 * 直せる程度のずれで断らない (入力欄から来る値とは扱いが違う)。
 */
export function titleFromDescription(description: string): string {
  const stripped = description.endsWith(DESCRIPTION_SUFFIX)
    ? description.slice(0, -DESCRIPTION_SUFFIX.length)
    : description;

  const collapsed = stripped.replace(/\s+/g, " ").trim();
  if (collapsed === "") return DEFAULT_TITLE;
  return collapsed.length > TITLE_MAX_LENGTH
    ? collapsed.slice(0, TITLE_MAX_LENGTH).trimEnd()
    : collapsed;
}

/** タイトルファイルの名前に使えない文字か (区切り・制御文字 C0 と DEL)。 */
function isUnsafeTitleChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return char === "/" || char === "\\" || code < 0x20 || code === 0x7f;
}

/** 作品名が空・使えない文字だけのときの名前。 */
const UNTITLED = "untitled";

/**
 * タイトルファイルの名前 (#303 / ADR 0046)。`!<作品名>.md`。
 *
 * gist.github.com の一覧とページの見出しは ASCII 順で先頭のファイル名になる。`!` で
 * 始めて `LICENSE` や作者のファイルより前に並べ、見出しを作品名にする。Gist の
 * ファイル名に使えない区切り (`/` `\`) と改行などの制御文字は `-` に置き換える
 * (canvastage の `titleFileName` と同じ扱い)。作品名は `TITLE_MAX_LENGTH` (100) 文字
 * までなので、ファイル名の長さ上限 (255) には届かない。
 */
export function titleFileName(title: string): string {
  const safe = Array.from(title, (char) =>
    isUnsafeTitleChar(char) ? "-" : char
  )
    .join("")
    .trim();
  return `${TITLE_FILE_PREFIX}${safe === "" ? UNTITLED : safe}.md`;
}

/**
 * タイトルファイルの中身。1 行目の目印 (`TITLE_FILE_MARKER`) で p5stage のものと見分ける。
 *
 * 作品の URL は書かない。限定公開の作品の URL を GitHub 上で辿れるようにしないため
 * (`LICENSE` が公開の作品にだけ URL を書くのと同じ理由)。
 */
export function titleFileContent(
  title: string,
  aiInvolvement: AiInvolvement | null = null
): string {
  // AI の関与の申告 (#458 / ADR 0071) は、作者が選んだときだけ 1 行足す。
  const involvement = aiInvolvementTitleLine(aiInvolvement);
  const meta =
    involvement === null
      ? "p5stage sketch"
      : `p5stage sketch\n\n${involvement}`;
  return `${TITLE_FILE_MARKER}\n# ${title}\n\n${meta}\n`;
}

/**
 * Gist が受け付けないファイル (中身が空白だけ) の名前。
 *
 * Gist API は中身が空・空白だけのファイルを 422 で拒む。**送ってみて失敗するのではなく
 * 手前で弾く**。失敗すると保存要求そのものが落ちて、他のファイルの変更まで書けなくなる。
 *
 * 空ファイルを黙って落とす手もあるが、それだと「保存したのに次に開くと無い」になる。
 * Gist の制約はスケッチ形式の制約でもある (ADR 0002) ので、理由を見せて断る。
 */
export function unsavableFileNames(files: SketchFiles): string[] {
  return Object.keys(files).filter((name) => (files[name] ?? "").trim() === "");
}

/**
 * 前回の Gist のうち、差分の対象にしてよいファイル名。
 *
 * **中身を読めなかったファイル (`GistContent.truncated`) は外す**。エディタはその中身を
 * 受け取っていないので、差分を取ると「消えたファイル」に見えてしまう。触れなければ
 * PATCH はそのまま残すので、外すことが保護になる。
 */
export function replaceableNames(content: {
  readonly files: SketchFiles;
  readonly truncated: readonly string[];
}): string[] {
  return Object.keys(content.files);
}

/**
 * 一覧に載りきらない Gist (`GistContent.fileListIncomplete`) で、保存すると載っていない
 * ファイルを失いうる名前 (#1192 / ADR 1192)。空なら保存してよい。
 *
 * - 足した名前: 載っていないファイルと同じ名前かもしれず、知らずに上書きする
 * - 消した名前: 1 つ減ると載っていなかったファイルが一覧に現れる。エディタはそれを知らないので、
 *   次の保存の差分が「作者が消した」と見て消す
 *
 * 名前の変更は両方に当たる。全部載っている Gist では常に空。
 */
export function unsafeNameChanges(
  files: SketchFiles,
  current: {
    readonly files: SketchFiles;
    readonly fileListIncomplete: boolean;
  }
): string[] {
  if (!current.fileListIncomplete) return [];
  return [
    ...Object.keys(files).filter((name) => !Object.hasOwn(current.files, name)),
    ...Object.keys(current.files).filter((name) => !Object.hasOwn(files, name)),
  ];
}

export interface BuildGistFilesOptions {
  /** 作品名。タイトルファイル (`titleFileName`) を書く。 */
  readonly title: string;
  /**
   * Gist に今ある作者のファイル名 (`replaceableNames`)。そこから消えたものは `null` を
   * 送って削除する。新しく作る Gist なら空。
   */
  readonly previousNames?: readonly string[];
  /**
   * Gist に今あるタイトルファイルの名前 (`GistContent.titleFiles`)。今の作品名の
   * ものでなければ `null` を送って消す (改名の後始末)。
   */
  readonly previousTitleFiles?: readonly string[];
  /**
   * Gist にあるが中身を読めなかったファイルの名前 (`GistContent.truncated`)。同じ名前の
   * タイトルファイルを書かない (目印を確かめられず、作者のファイルかもしれない — #1187)。
   */
  readonly unreadableNames?: readonly string[];
  /** `LICENSE` に書く中身 (`licenseTextFor`)。null なら書かない。 */
  readonly license?: string | null;
  /** タイトルファイルに書く AI の関与の申告 (ADR 0071)。null・省略は未申告。 */
  readonly aiInvolvement?: AiInvolvement | null;
}

/**
 * 送るファイルを組み立てる。
 *
 * `previousNames` から消えたものは `null` を送って削除する。PATCH は**送らなかった
 * ファイルをそのまま残す**ので、これをやらないとエディタで消したファイルが Gist に
 * 残り続け、次に開いたときに甦る。
 *
 * `license` は `LICENSE` に書く中身 (#289 / ADR 0044 の決定 3 — `licenseFileContent`)。
 * **null なら書かず、消しもしない。** ライセンスが未指定の作品 (決定 5) の Gist に
 * 作者自身の `LICENSE` があれば、それは作者の持ち物なので残す。`previousNames` には
 * `LICENSE` が載らない (`parseGistContent` が外す) ので、差分で消えることもない。
 *
 * タイトルファイル (#303 / ADR 0046) は保存のたびに書き、作品名が変わっていれば
 * 古いものを消す。**作者のファイルに同じ名前があれば書かない** — 取り込んだ Gist に
 * 目印の無い `!<作品名>.md` があったとき、作者のファイルを上書きしないため。
 */
export function buildGistFiles(
  files: SketchFiles,
  options: BuildGistFilesOptions
): GistFilePayload {
  const payload: Record<string, { content: string } | null> = {};

  for (const name of Object.keys(files)) {
    payload[name] = { content: files[name] ?? "" };
  }
  for (const name of options.previousNames ?? []) {
    if (!(name in payload)) payload[name] = null;
  }
  const license = options.license ?? null;
  if (license !== null) payload[LICENSE_FILE] = { content: license };

  return {
    ...payload,
    ...titleFileEntries(
      options.title,
      options.aiInvolvement ?? null,
      // 消す (null を送る) 作者のファイルは名前を空ける。
      [
        ...Object.keys(payload).filter((name) => payload[name] !== null),
        ...(options.unreadableNames ?? []),
      ],
      options.previousTitleFiles ?? []
    ),
  };
}

/**
 * タイトルファイルの書き込みと、古いタイトルファイルの削除 (#303 / ADR 0046)。
 *
 * `taken` は作者のファイルなど、Gist に今ある (または同じ要求で書く) タイトルファイル
 * 以外の名前。**今の作品名のファイル名がそこにあれば書かない** — 取り込んだ Gist に
 * 目印の無い `!<作品名>.md` があったとき、作者のファイルを上書きしないため。
 * `previousTitleFiles` (`GistContent.titleFiles`) のうち今の名前でないものは `null` で消す。
 */
function titleFileEntries(
  title: string,
  aiInvolvement: AiInvolvement | null,
  taken: readonly string[],
  previousTitleFiles: readonly string[]
): Record<string, { content: string } | null> {
  const entries: Record<string, { content: string } | null> = {};
  const current = titleFileName(title);
  if (!taken.includes(current)) {
    entries[current] = { content: titleFileContent(title, aiInvolvement) };
  }
  for (const name of previousTitleFiles) {
    if (name !== current && !taken.includes(name)) entries[name] = null;
  }
  return entries;
}

/**
 * 作品名か AI の関与の申告だけを変えたときに送るファイル (#303 / ADR 0071)。作者のファイルには触れない。
 *
 * 保存 (`buildGistFiles`) を待たずに見出しを新しい名前にするためのエンドポイント
 * (`api/sketches/[id]/gist-title.ts`) が使う。PATCH は送らなかったファイルを残すので、
 * 送るのはタイトルファイルの分だけで足りる。中身を読めなかった作者のファイル
 * (`truncated`) とも名前を重ねない。
 */
export function buildTitleFiles(
  content: {
    readonly files: SketchFiles;
    readonly truncated: readonly string[];
    readonly titleFiles: readonly string[];
  },
  title: string,
  aiInvolvement: AiInvolvement | null = null
): GistFilePayload {
  return titleFileEntries(
    title,
    aiInvolvement,
    [...Object.keys(content.files), ...content.truncated],
    content.titleFiles
  );
}
