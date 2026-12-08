/**
 * 同じ人の重複を見分けるためのハッシュ (#201 / ADR 0033 の決定 4)。
 *
 * 閲覧の点には「誰が」を残さない。残すのは、**同じ日・同じ作品・同じ相手なら同じ値に
 * なる**ハッシュだけで、集計はこれの種類数を数えて再読み込みや別タブの重複をまとめる。
 *
 * - **生の IP は残さない。** 材料は IP と User-Agent だが、秘密を鍵にした HMAC を
 *   通すので、Analytics Engine の中身だけからは元に戻せない
 * - **日付を混ぜる。** 同じ相手でも日が変われば別の値になり、日をまたいで辿れない
 * - **作品 ID を混ぜる。** 同じ相手でも作品が違えば別の値になり、「この人はどの作品を
 *   見たか」を作品をまたいで辿れない (重複をまとめる単位は作品 × 日なので、失うものは無い)
 *
 * 鍵は `GITHUB_CLIENT_SECRET` を使う (トークンの封筒と同じく、専用の secret を増やさない
 * — ADR 0009)。用途はラベルで分ける。
 *
 * **おおよその値として扱う** (決定 4)。同じ NAT の内側で同じ機種を使う人たち (教室の
 * 端末など) は 1 人にまとめられる。厳密な「ユニーク閲覧者数」は約束しない。
 *
 * Web Crypto しか使わない (Workers / Node 22 のどちらでも同じ実装が動く)。
 */

/** 用途のラベル。同じ秘密から作るほかの値 (トークンの鍵) と混ざらないようにする。 */
const LABEL = "p5stage:view-visitor:v1";

/** 残す長さ (バイト)。重複を見分けるだけなので 128 bit で足りる。 */
const HASH_BYTES = 16;

const encoder = new TextEncoder();

export interface VisitorInput {
  /** 閲覧を数える日 (`viewDayKey`)。 */
  readonly day: string;
  readonly sketchId: string;
  /** 接続元の IP。分からなければ空文字。 */
  readonly ip: string;
  readonly userAgent: string;
}

/** 重複を見分けるハッシュ (16 進 32 桁)。 */
export async function visitorHash(
  secret: string,
  input: VisitorInput
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  // 区切りは改行。どの材料にも改行は入らない (IP・日付・作品 ID は形が決まっており、
  // ヘッダの値は改行を持てない)。User-Agent を最後に置くので、仮に入っても境界はずれない。
  const message = [
    LABEL,
    input.day,
    input.sketchId,
    input.ip,
    input.userAgent,
  ].join("\n");
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(message)
  );

  return [...new Uint8Array(signature, 0, HASH_BYTES)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
