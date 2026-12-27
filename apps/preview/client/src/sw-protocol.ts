/**
 * ランナーと、スケッチのファイルを配る Service Worker (`../sw.ts`) の取り決め (ADR 0096)。
 *
 * 両者は別々に束ねられる (Service Worker はクラシックスクリプトとして単体で読むため、
 * `vite.sw.config.ts` が IIFE にする)。同じ値と同じ読み方をここに置き、両方から import する。
 * DOM にも Service Worker にも依存しない純粋な処理だけを置く。
 */

import { mimeForFileName } from "./mime";

/** ランナー文書のパス。Service Worker の制御範囲でもある。 */
export const RUNNER_PATH = "/runner/";

/** Service Worker のスクリプト。制御範囲 (`RUNNER_PATH`) の内側に置く。 */
export const SERVICE_WORKER_URL = `${RUNNER_PATH}sw.js`;

/** ファイルを配るパス。制御範囲の内側でないと、スケッチの要求が Service Worker に届かない。 */
export const FILES_PATH = `${RUNNER_PATH}files/`;

/**
 * 交わすメッセージの種類。
 *
 * - `claim`: 制御下に入れてくれ (強制再読み込みで開かれた文書のため)
 * - `put` / `drop`: 世代のファイルを渡す・捨てる
 * - `request`: Service Worker がメモリを失ったときの問い合わせ (向きが逆)
 */
export const MESSAGE_TYPES = {
  claim: "p5stage-claim",
  put: "p5stage-files-put",
  drop: "p5stage-files-drop",
  request: "p5stage-files-request",
} as const;

/** 1 ファイルの答え方。中身を返すか、アセットの配信先へ転送する。 */
export type Entry =
  | { readonly body: string | Blob; readonly type: string }
  | { readonly redirect: string };

/** Service Worker がファイルを引く鍵。URL の `<ランナー>/<世代>` の部分と同じ。 */
export function generationKey(runnerId: string, generation: number): string {
  return `${encodeURIComponent(runnerId)}/${generation}`;
}

/** その世代のファイルを置くフォルダの URL (末尾は `/`)。 */
export function generationBaseUrl(
  origin: string,
  runnerId: string,
  generation: number
): string {
  return `${origin}${FILES_PATH}${generationKey(runnerId, generation)}/`;
}

/**
 * ファイルを置く URL。ブラウザが相対参照 `<名前>` を解決した結果と同じになるようにする。
 *
 * `%`・`#`・`?` だけは名前の一部として残すために符号化する (そのままだと URL の
 * 区切りとして読まれる)。それ以外 (空白・日本語など) は URL の解決に任せる —
 * ブラウザがスケッチの中の参照を解決するときと同じ規則で符号化される。
 */
export function fileUrl(base: string, name: string): string {
  const escaped = name
    .replace(/%/g, "%25")
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F");
  return new URL(escaped, base).href;
}

/**
 * 要求のパスから、世代の鍵とファイル名を読む。ファイルを配るパスでなければ null。
 * `fileUrl` の逆 (`<ランナー>/<世代>/<名前>`)。
 */
export function readFilePath(
  pathname: string
): { key: string; name: string } | null {
  if (!pathname.startsWith(FILES_PATH)) return null;
  const rest = pathname.slice(FILES_PATH.length);
  const first = rest.indexOf("/");
  const second = rest.indexOf("/", first + 1);
  if (first <= 0 || second <= first + 1) return null;
  const name = rest.slice(second + 1);
  if (name === "") return null;
  try {
    return { key: rest.slice(0, second), name: decodeURIComponent(name) };
  } catch {
    return null;
  }
}

/**
 * Service Worker へ渡すファイル一覧。
 *
 * アセットは配信オリジンへの転送で答える。CSS の `url()` や Worker の中からの参照のように、
 * ブリッジが届かない経路でも読めるようにするため。同じ名前のファイルがあればそちらを
 * 勝たせる (`runner-main.ts` の `buildRuntimeUrls` と同じ重ね順)。
 *
 * 上演の前に手元へ揃えた素材 (`stored`) は、転送せずに中身で答える (#835)。
 */
export function buildEntries(
  files: Readonly<Record<string, string>>,
  assets: Readonly<Record<string, string>>,
  stored: ReadonlyMap<string, Blob> = new Map()
): [string, Entry][] {
  const entries = new Map<string, Entry>();
  for (const [name, url] of Object.entries(assets)) {
    const blob = stored.get(name);
    entries.set(
      name,
      blob === undefined
        ? { redirect: url }
        : { body: blob, type: blob.type || mimeForFileName(name) }
    );
  }
  for (const [name, content] of Object.entries(files)) {
    entries.set(name, { body: content, type: mimeForFileName(name) });
  }
  return [...entries];
}

function isEntry(value: unknown): value is Entry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  if ("redirect" in entry) {
    // 転送先は配信オリジンの URL だけ。javascript: などはここで落とす。
    return (
      typeof entry.redirect === "string" && /^https?:\/\//.test(entry.redirect)
    );
  }
  return (
    (typeof entry.body === "string" || entry.body instanceof Blob) &&
    typeof entry.type === "string"
  );
}

/**
 * 受け取ったファイル一覧を読む。形が崩れていれば null。
 *
 * Service Worker にはスケッチの文書からも postMessage が届きうる (他者のコードが動いている)。
 * 受け取った値はここを通してから使う。
 */
export function readEntries(value: unknown): Map<string, Entry> | null {
  if (!Array.isArray(value)) return null;
  const entries = new Map<string, Entry>();
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [name, entry] = item as [unknown, unknown];
    if (typeof name !== "string" || !isEntry(entry)) return null;
    entries.set(name, entry);
  }
  return entries;
}
