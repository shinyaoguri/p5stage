/**
 * スタジオの ID と招待 URL の鍵の生成。
 *
 * どちらも URL に出る。ID は作品と同じ理由 (数えさせない) で乱数にし、長さも作品と
 * 揃える (96 bit)。招待の鍵は**知っていれば参加できる**こと自体が権限なので、
 * ID より広く 144 bit 取る。
 */

const ID_BYTES = 12;
const INVITE_TOKEN_BYTES = 18;

/** 生成される ID の長さ (文字)。 */
export const STUDIO_ID_LENGTH = 16;
/** 生成される招待の鍵の長さ (文字)。 */
export const INVITE_TOKEN_LENGTH = 24;

/** URL に置ける形。バイト数を 3 の倍数にしてパディングを出さない。 */
function randomBase64Url(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  let binary = "";
  for (const byte of buffer) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
}

/** スタジオとコレクションの ID。 */
export function generateStudioId(): string {
  return randomBase64Url(ID_BYTES);
}

export function generateInviteToken(): string {
  return randomBase64Url(INVITE_TOKEN_BYTES);
}

/** URL から来た値が ID の形をしているか (存在の確認ではない)。 */
export function isStudioId(value: string): boolean {
  return new RegExp(`^[A-Za-z0-9_-]{${STUDIO_ID_LENGTH}}$`).test(value);
}

/** URL から来た値が招待の鍵の形をしているか (照合ではない)。 */
export function isInviteToken(value: string): boolean {
  return new RegExp(`^[A-Za-z0-9_-]{${INVITE_TOKEN_LENGTH}}$`).test(value);
}
