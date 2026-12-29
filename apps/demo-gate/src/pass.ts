/**
 * 合言葉を入れた人に渡す通行証。`<印>.<期限>.<署名>`。合言葉を変えると全部が無効になる。
 *
 * 印は合言葉から決まる固定の値で、ファイアウォールの規則 (docs/operations.md の「PR のデモ」) が見る。
 * 規則は署名を計算できないので、無い要求を Worker に届く前に断ることだけを受け持つ。
 */

export const PASS_COOKIE = "__Secure-p5stage-demo";

const LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

async function sign(text: string, phrase: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(phrase),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** ファイアウォールの規則が探す印。合言葉には戻せない。 */
export async function edgeMark(phrase: string): Promise<string> {
  return (await sign("edge", phrase)).slice(0, 32);
}

/** 長さと中身の違いが時間に出ないよう、署名にそろえてから比べる。 */
async function same(a: string, b: string): Promise<boolean> {
  const key = crypto.randomUUID();
  return (await sign(a, key)) === (await sign(b, key));
}

export async function samePhrase(
  given: unknown,
  phrase: string
): Promise<boolean> {
  return typeof given === "string" && (await same(given, phrase));
}

export async function issuePass(phrase: string, now: number): Promise<string> {
  const expires = String(now + LIFETIME_MS);
  return `${await edgeMark(phrase)}.${expires}.${await sign(expires, phrase)}`;
}

/** 1 度入れば、どの PR のデモも開ける。 */
export function passCookie(pass: string): string {
  return `${PASS_COOKIE}=${pass}; Domain=p5stage.org; Path=/; Max-Age=${LIFETIME_MS / 1000}; Secure; HttpOnly; SameSite=Lax`;
}

export async function readPass(
  request: Request,
  phrase: string,
  now: number
): Promise<boolean> {
  for (const cookie of (request.headers.get("Cookie") ?? "").split(";")) {
    const [name, value = ""] = cookie.trim().split("=");
    if (name !== PASS_COOKIE) continue;
    const [, expires = "", signature = ""] = value.split(".");
    if (
      Number(expires) > now &&
      (await same(signature, await sign(expires, phrase)))
    )
      return true;
  }
  return false;
}
