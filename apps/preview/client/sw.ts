/**
 * スケッチのファイルを、階層のある URL から配る Service Worker (ADR 0096)。
 *
 * ランナーが実行のたびにファイルを postMessage で渡し (`src/file-server.ts`)、ここは
 * `/runner/files/<ランナー>/<世代>/<名前>` への要求にそれを答える。取り決めは
 * `src/sw-protocol.ts`。`vite.sw.config.ts` がクラシックスクリプト (IIFE) に束ねる。
 *
 * **中身はメモリにだけ持つ。** Cache API や IndexedDB に置くと、preview オリジンの
 * ストレージを共有する他のスケッチ (別のタブで動く他人の作品) から作者の未保存の
 * コードが読める (ADR 0007 — スケッチ同士は互いの Storage を読める)。Service Worker は
 * 暇なときに止められてメモリを失うので、知らない世代を頼まれたら、そのファイルを持つ
 * ランナーへ問い合わせて取り戻す。
 */

import {
  MESSAGE_TYPES,
  RUNNER_PATH,
  readEntries,
  readFilePath,
  type Entry,
} from "./src/sw-protocol";

declare const self: ServiceWorkerGlobalScope;

/** 取り戻しの問い合わせに答えが来るまで待つ上限。 */
const RECOVER_TIMEOUT_MS = 2000;

/** `<ランナー>/<世代>` → ファイル名 → 答え方。 */
const store = new Map<string, Map<string, Entry>>();

/** 1 つのランナーに問い合わせる。持ち主でなければ答えが来ず、時間切れで null。 */
function ask(client: Client, key: string): Promise<Map<string, Entry> | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event: MessageEvent) => {
      resolve(readEntries(event.data));
    };
    client.postMessage({ type: MESSAGE_TYPES.request, key }, [channel.port2]);
    setTimeout(() => resolve(null), RECOVER_TIMEOUT_MS);
  });
}

/** メモリを失った後に、ファイルを持つランナーへ問い合わせる。 */
async function recover(key: string): Promise<Map<string, Entry> | null> {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const runners = windows.filter(
    (client) => new URL(client.url).pathname === RUNNER_PATH
  );
  const answers = await Promise.all(runners.map((client) => ask(client, key)));
  const entries = answers.find((answer) => answer !== null) ?? null;
  if (entries !== null) store.set(key, entries);
  return entries;
}

function respond(entry: Entry | undefined): Response {
  if (entry === undefined) {
    return new Response("", { status: 404, statusText: "Not Found" });
  }
  if ("redirect" in entry) return Response.redirect(entry.redirect, 302);
  return new Response(entry.body, { headers: { "Content-Type": entry.type } });
}

self.addEventListener("install", () => {
  // 古い版が動いていても待たずに入れ替わる。新しい版はメモリが空だが、
  // 頼まれた世代はランナーから取り戻せる。
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // 登録した文書 (初めて開いたランナー) をすぐに制御下へ入れる。入れないと、
  // 最初の実行が blob の配り方に倒れる。
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const data = event.data as {
    type?: unknown;
    key?: unknown;
    entries?: unknown;
  } | null;
  if (data === null || typeof data !== "object") return;

  // 強制再読み込みで開かれた文書は制御されない。ランナーが頼んできたら取り込み直す。
  if (data.type === MESSAGE_TYPES.claim) {
    event.waitUntil(self.clients.claim());
    return;
  }
  if (typeof data.key !== "string") return;
  if (data.type === MESSAGE_TYPES.put) {
    const entries = readEntries(data.entries);
    if (entries !== null) store.set(data.key, entries);
    event.ports[0]?.postMessage(entries !== null);
    return;
  }
  if (data.type === MESSAGE_TYPES.drop) {
    store.delete(data.key);
  }
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // ここ以外 (ランナー本体・他オリジンの CDN など) には手を出さず、普段どおりに通す。
  if (url.origin !== self.location.origin) return;
  const path = readFilePath(url.pathname);
  if (path === null) return;

  // クエリは見ない — `b.js?v=1` も `b.js` として答える (index.html の書き換えと同じ扱い)。
  const known = store.get(path.key);
  if (known !== undefined) {
    event.respondWith(respond(known.get(path.name)));
    return;
  }
  event.respondWith(
    recover(path.key).then((entries) => respond(entries?.get(path.name)))
  );
});
