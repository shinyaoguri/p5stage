/**
 * コレクションの締切と `<input type="datetime-local">` の値の行き来 (#207)。
 *
 * D1 にも DOM にも触らない。`datetime-local` の値 (`2027-04-10T23:59`) は時刻帯を
 * 持たないので、**入力した人の時刻帯で読むのはブラウザでなければできない**。
 * ブラウザがここでエポックミリ秒に直してから送り、サーバは数値だけを受ける
 * (`input.ts` の `parseCollectionInput`)。編集欄の初期値も同じ理由でブラウザが埋める
 * (サーバは JST で描く — `lib/time/date-time.ts`)。
 *
 * どちらの向きも実行環境の時刻帯 (`Date` のローカル時刻) を使う。
 */

const LOCAL_VALUE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

const pad = (value: number): string => String(value).padStart(2, "0");

/**
 * 入力欄の値をエポックミリ秒に。空は締切なし (null)、読めない値は undefined。
 *
 * `new Date(文字列)` に任せず自分で区切る。ブラウザの実装差 (秒の有無や区切り) で
 * 読み方が変わらないようにし、存在しない日 (2 月 30 日) が翌月へ繰り越されるのも断る。
 */
export function deadlineFromLocalValue(
  value: string
): number | null | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const match = LOCAL_VALUE.exec(trimmed);
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second] = match
    .slice(1)
    .map((part) => (part === undefined ? 0 : Number(part)));
  const date = new Date(
    year ?? 0,
    (month ?? 1) - 1,
    day ?? 1,
    hour ?? 0,
    minute ?? 0,
    second ?? 0
  );
  // 繰り越しが起きていないか (2 月 30 日 → 3 月 2 日 など)。
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== (month ?? 1) - 1 ||
    date.getDate() !== day
  ) {
    return undefined;
  }
  return date.getTime();
}

/** エポックミリ秒を入力欄の値に (分まで)。締切なしは空。 */
export function deadlineToLocalValue(deadlineAt: number | null): string {
  if (deadlineAt === null) return "";
  const date = new Date(deadlineAt);
  return (
    `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}
