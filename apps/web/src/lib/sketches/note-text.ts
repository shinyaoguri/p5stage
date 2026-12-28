/**
 * 版のメモの文 (#1566 / ADR 1566)。整えて、載せてはいけないものが混じっていないかを見る。
 *
 * メモは版を見られる人みなに見せる。AI に任せた作業の記録を写すと、トークンや端末のフォルダの場所が
 * 混じりやすい。見落としはありうるので、守りの最後ではなく、うっかりを止める段。
 */

/** 長さの上限 (見た目の文字数)。 */
export const NOTE_MAX_LENGTH = 140;

export type NoteProblem = "note_too_long" | "note_secret" | "note_path";

/** よく使われるサービスの、決まった形のトークンと鍵。 */
const TOKENS =
  /gh[a-z]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|npm_[A-Za-z0-9]{20,}|\bsk-[\w-]{16,}|\bxox[a-z]-[\w-]{10,}|\bAKIA[A-Z0-9]{12,}|\bAIza[\w-]{30,}|\beyJ[\w-]{10,}\.[\w-]+|-----BEGIN |:\/\/[^\s/:@]+:[^\s/@]+@/;

/** 形の決まっていない鍵。英字と数字の混じった、区切りの無い長い並び。 */
const LONG_RUN = /[A-Za-z0-9+=]{32,}/g;

/** 端末のファイルの場所。URL の途中 (`example.com/home/`) は当てない。 */
const DEVICE_PATH =
  /(?<![\w.~-])\/(?:Users|home|root|private|var|tmp|etc|opt|mnt|media|srv|usr|Volumes|Library|Applications)\/|(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\[\w.-]+\\|file:\/\//i;

/**
 * 1 行に整える。改行と続いた空白は 1 つの空白にし、制御文字と、文の向きを変えて別の文に見せる
 * 文字は落とす。
 */
export function normalizeNote(text: string): string {
  return text
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

/** 整えたメモを保存できない理由。無ければ null。 */
export function noteProblem(note: string): NoteProblem | null {
  if ([...note].length > NOTE_MAX_LENGTH) return "note_too_long";
  if (
    TOKENS.test(note) ||
    (note.match(LONG_RUN) ?? []).some(
      (run) => /[A-Za-z]/.test(run) && /[0-9]/.test(run)
    )
  )
    return "note_secret";
  if (DEVICE_PATH.test(note)) return "note_path";
  return null;
}
