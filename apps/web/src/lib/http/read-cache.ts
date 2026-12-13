import { IMMUTABLE_CACHE_CONTROL } from "../assets/blob-store";

type Store = Pick<Cache, "match" | "put">;

function edge(): Store | undefined {
  return typeof caches === "undefined"
    ? undefined
    : (caches as unknown as { default: Cache }).default;
}

// 公開 URL とキャッシュの内部データを分ける。キーは呼び出し側で確定した値のみ。
function keyOf(name: string): Request {
  return new Request("https://public-data.p5stage.internal/v1/" + name);
}

// 同じ isolate 内で初回の取得が重なった場合も、共有するのは読み終えた値だけ。
// Response・ストリーム・認証情報は要求をまたいで使わない。
const pending = new Map<string, Promise<unknown>>();
const MAX_PENDING = 128;

// ライブ中も進行中の読み取りだけをまとめる。完了した値はここには残さない。
export async function together<T>(
  key: string,
  load: () => Promise<T>
): Promise<T> {
  const current = pending.get(key);
  if (current) {
    // 取得元の要求が切断されても後続の要求を待たせ続けない。
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = Symbol();
    try {
      const result = await Promise.race([
        current,
        new Promise<typeof expired>((resolve) => {
          timer = setTimeout(() => resolve(expired), 3000);
        }),
      ]);
      if (result !== expired) return result as T;
      if (pending.get(key) === current) pending.delete(key);
      return together(key, load);
    } finally {
      clearTimeout(timer);
    }
  }
  const promise = load();
  if (pending.size >= MAX_PENDING) return promise;
  pending.set(key, promise);
  try {
    return await promise;
  } finally {
    if (pending.get(key) === promise) pending.delete(key);
  }
}

export async function cachedData<T>(
  name: string,
  load: () => Promise<T>,
  seconds = 60,
  cache = edge()
): Promise<T> {
  if (!cache) return load();
  const key = keyOf(name);
  async function read(store: Store) {
    try {
      const hit = await store.match(key);
      if (hit) return await hit.json<T>();
    } catch {
      // キャッシュを読めなければ、通常の読み出しを行う。
    }
    const value = await load();
    if (value !== null) {
      try {
        await store.put(
          key,
          Response.json(value, {
            headers: { "Cache-Control": "public, max-age=" + seconds },
          })
        );
      } catch {
        // 保存に失敗しても、すでに取得した値を返せる。
      }
    }
    return value;
  }
  return together(key.url, () => read(cache));
}

// Cache API は拠点単位。GC で数千個消す場合にも世代の更新は一度で済む。
// 他拠点・世代の失効や保存失敗を考慮し、画像自体の寿命も 60 秒に制限する。
const fileEpoch = "files/epoch";
export async function invalidateFiles(cache = edge()): Promise<void> {
  if (!cache) return;
  try {
    await cache.put(
      keyOf(fileEpoch),
      new Response(crypto.randomUUID(), {
        headers: { "Cache-Control": "public, max-age=300" },
      })
    );
  } catch {
    // 削除済みの実体に対するキャッシュは期限でも消える。
  }
}

// 配信ホストの不変オブジェクトだけ。部分応答と条件付きの評価は従来どおり R2 に任せる。
export async function cachedFile(
  request: Request,
  name: string,
  load: () => Promise<Response>,
  defer: (task: Promise<void>) => void,
  cache = edge()
): Promise<Response> {
  if (
    !cache ||
    request.method !== "GET" ||
    [
      "Range",
      "If-Match",
      "If-None-Match",
      "If-Modified-Since",
      "If-Unmodified-Since",
    ].some((h) => request.headers.has(h))
  )
    return load();
  let key: Request;
  try {
    const epoch = await cache.match(keyOf(fileEpoch));
    key = keyOf(
      "files/" + (epoch ? await epoch.text() : "initial") + "/" + name
    );
    const hit = await cache.match(key);
    if (hit) {
      const response = new Response(hit.body, hit);
      response.headers.set("Cache-Control", IMMUTABLE_CACHE_CONTROL);
      return response;
    }
  } catch {
    return load();
  }
  const response = await load();
  if (response.status === 200) {
    try {
      const copy = response.clone();
      copy.headers.set("Cache-Control", "public, max-age=60");
      // 保存完了を待ってから配信すると clone の片側に素材全体がたまる。
      defer(cache.put(key, copy).catch(() => undefined));
    } catch {
      // R2 の正常な応答は維持する。
    }
  }
  return response;
}
