/**
 * メンバーの作品の Gist をまとめてクローンするシェルスクリプト (#446 / ADR 0087)。
 *
 * D1 にも DOM にも触らない純関数。対象の行 (設定がオンの間にコレクションに出された作品) は
 * ストアの `listGistCloneTargets` が引き、ここはディレクトリの並べ方とスクリプトの文面を
 * 決める。
 *
 * **スクリプトに入れる値は、すべて人が付けた名前か外から来た値として扱う。** コレクション名・
 * 作品の題は主催やメンバーが自由に付けられ、login と Gist ID も D1 の値をそのまま信じない。
 *
 * - シェルの引数は単一引用符で囲む (`shellQuote`)。`'` は `'\''` に開いて閉じ直す。
 *   単一引用符の中では `$` もバッククォートも展開されない
 * - ディレクトリ名の 1 段は `safePathSegment` で作る。区切り (`/` `\`)・制御文字・
 *   Windows で使えない文字を `_` に替え、前後の `.` を落とすので、`..` や絶対パスにならない。
 *   スタジオ ID だけは形 (`isStudioId`) を確かめてそのまま入れる (削ると ID からずれる)
 * - Gist ID は 16 進の形 (`isGistId`) だけを通す。それ以外の行はスクリプトに入れない
 * - コメントに出す題は改行・制御文字を落とす (コメントから抜けて行を足せないように)
 * - `git clone -- <URL> <dir>` と `--` を置き、ディレクトリ名がオプションに読まれないようにする
 */

import type { Localized } from "@p5stage/shared";

import type { Locale } from "../i18n/locale";
import { defineMessages } from "../i18n/messages";
import { isGitHubLogin } from "../sketches/content";
import { isGistId } from "../sketches/gist-ref";
import { isStudioId } from "./id";

/**
 * 作品を出す欄の告知 (設定がオンのスタジオに、メンバーとして出すとき)。エディタの
 * 「スタジオへ出す」とスタジオページの「作品を出す」の両方に同じ文を出す。
 */
export const GIST_CLONE_SUBMIT_NOTICE: Localized = {
  en: "Hosts can download this sketch's Gist, with every saved revision, once you submit it.",
  ja: "出すと、この作品の Gist (保存した全部の版) を、主催がまとめて取得できるようになります。",
};

/** 参加の画面の告知 (設定がオンのスタジオ)。 */
export const GIST_CLONE_JOIN_NOTICE: Localized = {
  en: "Hosts can download the Gists of sketches you submit here, with every saved revision.",
  ja: "ここに出した作品の Gist (保存した全部の版) を、主催はまとめて取得できます。",
};

/** スクリプトに入れる作品 1 件。ストアが返す形。 */
export interface GistCloneTarget {
  readonly collectionId: string;
  readonly collectionTitle: string;
  /** コレクションの並び順 (スタジオページと同じ)。 */
  readonly collectionPosition: number;
  readonly userId: number;
  readonly login: string;
  readonly sketchId: string;
  readonly sketchTitle: string;
  readonly gistId: string;
  /** 出した時刻。同じ人が同じコレクションに複数出したときの番号の順に使う。 */
  readonly addedAt: number;
  /**
   * 出した版がまだ作者の Gist に届いていない (#1015)。Gist へ後から送る作品 (#1014) では、
   * 届く前に取得するとその版が入らない。スクリプトの中で知らせる。
   */
  readonly pending: boolean;
}

/** スクリプトの見出しに要るもの。 */
export interface GistCloneScriptInput {
  readonly studioId: string;
  readonly studioTitle: string;
  /** スタジオのコレクション全部 (並び順の番号を振るため。作品が無いものも含める)。 */
  readonly collections: readonly {
    readonly id: string;
    readonly title: string;
  }[];
  readonly targets: readonly GistCloneTarget[];
  /** 作品ページの URL の頭 (`https://p5stage.example`)。 */
  readonly origin: string;
  readonly now: number;
  /** コメントの言語。主催が開いていた設定の画面と同じにする。 */
  readonly locale?: Locale;
}

/** スクリプトのコメント。`\n` は 1 行ずつのコメントになる。実行中の表示はどの端末でも読める英数字だけにする。 */
const scriptMessages = defineMessages(
  {
    about: (studio: string) =>
      `Clones the Gists of sketches that members submitted to “${studio}” on p5stage.`,
    createdAt: (time: string) => `Created: ${time}`,
    scope: (count: number) =>
      `Sketches: ${count} (submitted while downloads were on; hosts' picks aren't included)`,
    pending: (count: number) =>
      `${count} of them ${count === 1 ? "has a submitted revision" : "have submitted revisions"} not in the author's Gist yet.\nRun this again later to get ${count === 1 ? "it" : "them"}.`,
    usage: (file: string, root: string) =>
      `Usage: run \`sh ${file}\` in the folder that holds this file.\nSketches go to ${root}/<number>-<collection>/<login> (<login>_2 and so on for more from the same person).`,
    notes:
      "Each Gist is a git repository with every saved revision.\nRun this again to update. Your local changes aren't overwritten.\nIf a folder now belongs to another sketch, it's reported and left as is. Run this in an empty folder instead.\nSketches belong to their authors. Use them only for the purpose you told the studio.",
    pendingOne: "The submitted revision isn't in the author's Gist yet.",
  },
  {
    about: (studio) =>
      `p5stage のスタジオ「${studio}」で、メンバーが出した作品の Gist をまとめてクローンします。`,
    createdAt: (time) => `作った時刻: ${time}`,
    scope: (count) =>
      `対象: 取得を許している間に出された作品 ${count} 件 (主催のピックは含みません)`,
    pending: (count) =>
      `うち ${count} 件は、出された版がまだ作者の Gist に届いていません。\n少し時間をおいてもう一度実行すると、届いた版まで更新します。`,
    usage: (file, root) =>
      `使い方: このファイルを置いたディレクトリで \`sh ${file}\` を実行します。\n${root}/<番号>-<コレクション>/<login> に並びます (同じ人の 2 つ目以降は <login>_2 …)。`,
    notes:
      "Gist は git のリポジトリなので、保存した全部の版が手元に入ります。\nもう一度実行すると最新の版まで更新します (手元の変更は上書きしません)。\n同じ名前のディレクトリに別の作品が入っていれば、触らずに知らせます。空のディレクトリで実行し直してください。\n作品は作者のものです。スタジオで伝えた目的の範囲で扱ってください。",
    pendingOne: "出された版はまだ作者の Gist に届いていません。",
  }
);

const comment = (text: string): string[] =>
  text.split("\n").map((line) => `# ${line}`);

/** 並べた後の 1 件。 */
export interface GistClonePlan {
  readonly target: GistCloneTarget;
  /** スクリプトを流したディレクトリからの相対パス。 */
  readonly path: string;
  readonly cloneUrl: string;
}

/** ディレクトリ名の 1 段の長さの上限 (文字数)。長い題でも扱いやすい長さに切る。 */
export const PATH_SEGMENT_MAX_LENGTH = 50;

/**
 * ディレクトリ名に使えない文字。パスの区切り・Windows で使えない記号・制御文字
 * (`\p{Cc}`)・書式文字 (`\p{Cf}` — 双方向の上書きなど、見た目と中身を食い違わせるもの)・
 * 行と段落の区切り。空白も扱いにくいので替える。
 */
const UNSAFE_PATH_CHARS = /[/\\:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]/gu;

/**
 * 文字列をシェルの引数 1 つにする。単一引用符で囲み、中の `'` は `'\''` にする。
 * 単一引用符の中は何も展開されないので、`$`・バッククォート・`\`・改行もそのまま渡る。
 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * ディレクトリ名の 1 段を作る。空になれば `fallback`。
 *
 * 結果は `/` `\` を含まず、`.` で始まりも終わりもしないので、`.`・`..`・隠しファイル・
 * 絶対パスにはならない。先頭の `-` も落とす (オプションと読み違えられないように)。
 */
export function safePathSegment(value: string, fallback: string): string {
  const replaced = value
    .normalize("NFC")
    .replace(UNSAFE_PATH_CHARS, "_")
    .replace(/_+/g, "_");
  // 長さは文字 (コードポイント) で数える。サロゲートペアの途中で切らない。
  const cut = Array.from(replaced).slice(0, PATH_SEGMENT_MAX_LENGTH).join("");
  const trimmed = cut.replace(/^[._-]+|[._]+$/gu, "");
  return trimmed === "" ? fallback : trimmed;
}

/** コメントに出す文。改行・制御文字・書式文字を空白に替える。 */
function commentText(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/ +/g, " ")
    .trim();
}

/**
 * メンバーのディレクトリ名。GitHub の login は英数字とハイフンだけなので、`_` で番号を
 * 付ければ別の人の login と重ならない。login の形でなければ (起きないはずだが) 利用者 ID で
 * 名付ける — これも `_` を含むので実在の login と重ならない。
 */
function memberSegment(login: string, userId: number): string {
  return isGitHubLogin(login) ? login : `user_${userId}`;
}

/** Gist を履歴ごとクローンする URL。secret Gist も URL で取れる。 */
export function gistCloneUrl(gistId: string): string {
  return `https://gist.github.com/${gistId}.git`;
}

/**
 * スクリプトを流したディレクトリの下に作る、ひとまとめのディレクトリ。
 *
 * スタジオ ID の形 (英数字・`-`・`_` の 16 文字) なら**そのまま**入れる (#830)。ID は
 * 先頭の `_` `-`・末尾の `_`・連続する `_` を含みうるが、汎用の `safePathSegment` に
 * 通すとそれらが削られ、ディレクトリ名とファイル名が ID からずれる。ID の文字はどれも
 * パスの区切りにも `.` にもならず、頭に `p5stage-studio-` が付くので `-` で始まりもしない。
 * ID の形でない値 (起きないはずだが) だけ `safePathSegment` で安全な 1 段にする。
 */
export function gistCloneRoot(studioId: string): string {
  const segment = isStudioId(studioId)
    ? studioId
    : safePathSegment(studioId, "studio");
  return `p5stage-studio-${segment}`;
}

/**
 * ディレクトリの並べ方を決める (ADR 0087 の決定 2)。
 *
 * `<root>/<NN>-<コレクション名>/<login>` 。コレクションは並び順の番号を頭に付ける
 * (同じ名前のコレクションがあっても重ならず、ファイラーでも並び順に並ぶ)。同じ人が同じ
 * コレクションに複数出したら、出した順に 2 つ目から `<login>_2`・`_3` とする。
 * Gist ID の形でない行は入れない。
 */
export function planGistClones(
  input: Pick<GistCloneScriptInput, "studioId" | "collections" | "targets">
): GistClonePlan[] {
  const root = gistCloneRoot(input.studioId);
  const width = Math.max(2, String(input.collections.length).length);
  const collectionDirs = new Map(
    input.collections.map((collection, index) => [
      collection.id,
      `${String(index + 1).padStart(width, "0")}-${safePathSegment(collection.title, "collection")}`,
    ])
  );
  const order = new Map(
    input.collections.map((collection, index) => [collection.id, index])
  );

  const sorted = input.targets
    .filter(
      (target) =>
        collectionDirs.has(target.collectionId) && isGistId(target.gistId)
    )
    .toSorted(
      (a, b) =>
        (order.get(a.collectionId) ?? 0) - (order.get(b.collectionId) ?? 0) ||
        memberSegment(a.login, a.userId).localeCompare(
          memberSegment(b.login, b.userId)
        ) ||
        a.addedAt - b.addedAt ||
        a.sketchId.localeCompare(b.sketchId)
    );

  const seen = new Map<string, number>();
  return sorted.map((target) => {
    const member = memberSegment(target.login, target.userId);
    const key = `${target.collectionId}\n${member}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    const name = count === 1 ? member : `${member}_${count}`;
    return {
      target,
      path: `${root}/${collectionDirs.get(target.collectionId) ?? "collection"}/${name}`,
      cloneUrl: gistCloneUrl(target.gistId.toLowerCase()),
    };
  });
}

/** スクリプトのファイル名。スタジオ ID の形 (英数字・`-`・`_`) だけで組む。 */
export function gistCloneFileName(studioId: string): string {
  return `${gistCloneRoot(studioId)}-clone.sh`;
}

/**
 * シェルスクリプトを組む。POSIX sh で動く (macOS・Linux・Git Bash)。
 *
 * ディレクトリの名前は並び (出した順・コレクションの並び順) で決まるので、作品の取り下げや
 * 並べ替えの後に流し直すと、同じ名前が別の作品を指しうる。そこで既にあるディレクトリは、
 * `origin` が同じ Gist なら `pull --ff-only` で最新の版まで進め、違えば触らずに失敗として
 * 知らせる (黙って飛ばすと、取り違えに気付けない)。1 つ失敗しても残りは続け、最後に失敗の
 * 数を出して 0 以外で終わる。GitHub が認証を求めても入力を待たない (`GIT_TERMINAL_PROMPT=0`)。
 *
 * 出した版がまだ作者の Gist に届いていない作品 (`pending` — #1015) は、見出しに件数を、
 * その作品の行の前にコメントを、実行時に stderr へ 1 行を出す。取得はするので失敗には
 * 数えない (届く前までの版は入る。流し直せば届いた版まで進む)。
 */
export function buildGistCloneScript(input: GistCloneScriptInput): string {
  const t = scriptMessages(input.locale ?? "ja");
  const plans = planGistClones(input);
  const root = gistCloneRoot(input.studioId);
  const pending = plans.filter((plan) => plan.target.pending).length;
  const lines = [
    "#!/bin/sh",
    ...comment(t.about(commentText(input.studioTitle))),
    ...comment(t.createdAt(new Date(input.now).toISOString())),
    ...comment(t.scope(plans.length)),
    ...(pending > 0 ? comment(t.pending(pending)) : []),
    "#",
    ...comment(t.usage(gistCloneFileName(input.studioId), root)),
    ...comment(t.notes),
    "",
    "set -u",
    // 消えた Gist などで GitHub が認証を求めても、入力を待って止まらずに失敗として数える。
    "GIT_TERMINAL_PROMPT=0",
    "GCM_INTERACTIVE=never",
    "export GIT_TERMINAL_PROMPT GCM_INTERACTIVE",
    "failed=0",
    "clone() {",
    '  if [ -e "$2" ]; then',
    '    if [ "$(git -C "$2" config --get remote.origin.url 2>/dev/null)" = "$1" ]; then',
    '      if ! git -C "$2" pull --quiet --ff-only; then',
    "        failed=$((failed + 1))",
    "        printf 'failed to update: %s\\n' \"$2\" >&2",
    "      fi",
    "    else",
    "      failed=$((failed + 1))",
    "      printf 'conflict (another work is already here): %s\\n' \"$2\" >&2",
    "    fi",
    "    return 0",
    "  fi",
    '  if ! git clone --quiet -- "$1" "$2"; then',
    "    failed=$((failed + 1))",
    "    printf 'failed: %s\\n' \"$2\" >&2",
    "  fi",
    "}",
    "",
  ];
  for (const plan of plans) {
    const permalink = `${input.origin}/s/${encodeURIComponent(plan.target.sketchId)}`;
    lines.push(`# ${commentText(plan.target.sketchTitle)} — ${permalink}`);
    if (plan.target.pending) {
      lines.push(...comment(t.pendingOne));
    }
    lines.push(`clone ${shellQuote(plan.cloneUrl)} ${shellQuote(plan.path)}`);
    if (plan.target.pending) {
      lines.push(
        `printf 'pending (the submitted revision has not reached the Gist yet): %s\\n' ${shellQuote(plan.path)} >&2`
      );
    }
  }
  lines.push(
    "",
    'if [ "$failed" -gt 0 ]; then',
    "  printf '%s failed\\n' \"$failed\" >&2",
    "  exit 1",
    "fi",
    ""
  );
  return lines.join("\n");
}
