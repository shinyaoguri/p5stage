/**
 * E2E と開発のデモモード (ADR 0053) のための宛先の差し替えを、ローカルに限って
 * 受け付ける (ADR 0013)。
 *
 * 差し替える宛先は「秘密を添えて叩く先」(GitHub なら利用者のアクセストークン、
 * Cloudflare の API ならアカウントの API トークン) なので、設定を 1 つ間違えた
 * (あるいは書き換えられた) だけで秘密が外部のホストへ流れる形は作らない。
 * 外向きの宛先を渡されたら `null` を返し、呼び出し側が本物の宛先へ倒す。
 */

/**
 * 差し替えを許すホスト。
 *
 * ループバックに限る。名前解決の先が動かないので、他所へ向けられない。
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * 差し替えの宛先をオリジンに直す。受け付けられなければ `null`。
 *
 * パスやクエリは持ち込ませない (`origin` はスキーム + ホスト + ポートだけ)。
 */
export function loopbackOrigin(
  override: string | null | undefined
): string | null {
  if (override === null || override === undefined || override === "") {
    return null;
  }

  let url: URL;
  try {
    url = new URL(override);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!LOOPBACK_HOSTS.has(url.hostname)) return null;

  return url.origin;
}
