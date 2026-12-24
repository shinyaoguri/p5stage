/** フォルダ名の長さの上限 (文字)。展開先のパスが長くなりすぎないように。 */
const MAX_FOLDER_CHARS = 80;

/**
 * ZIP のフォルダ名。作品名からファイル名に使えない文字を除く。残らなければ作品 ID。
 *
 * OS ごとに使えない文字 (`\ / : * ? " < > |`)・制御文字と、先頭・末尾の点と空白を除く。
 */
export function archiveFolderName(title: string, sketchId: string): string {
  const cleaned = title
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[\s.]+|[\s.]+$/gu, "");
  const clipped = Array.from(cleaned)
    .slice(0, MAX_FOLDER_CHARS)
    .join("")
    .replace(/[\s.]+$/u, "");
  return clipped === "" ? sketchId : clipped;
}
