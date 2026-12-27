/**
 * 上演の前に、作品の素材を手元へ揃える (#835)。
 *
 * 素材は使うときに配信元から読むので、上演の途中で初めて使う素材は、通信が切れていると読めない。
 * 上演では先に全部読み、blob URL に替えて渡す。置き場はこの文書のメモリだけ (ADR 0096)。
 */

import type { AssetUrls } from "@p5stage/shared";

/** 1 回の上演で素材を待つ上限。過ぎた分は配信元の URL のまま始める。 */
const FETCH_TIMEOUT_MS = 20_000;

export interface StoredAssets {
  /** 揃えられた素材の中身。 */
  readonly blobs: ReadonlyMap<string, Blob>;
  /** 作品に見せる URL。揃えられなかった素材は、配信元の URL のまま。 */
  readonly urls: AssetUrls;
  /** 揃えられなかった素材の数。 */
  readonly missing: number;
  release(): void;
}

export async function storeAssets(
  assets: AssetUrls,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<StoredAssets> {
  const signal = AbortSignal.timeout(timeoutMs);
  const names = Object.keys(assets);
  const blobs = new Map<string, Blob>();
  await Promise.all(
    names.map(async (name) => {
      try {
        const response = await fetch(assets[name]!, { signal });
        if (response.ok) blobs.set(name, await response.blob());
      } catch {
        // 配信元の URL のまま渡す。数は呼び出し側が知らせる。
      }
    })
  );
  const created = new Map(
    [...blobs].map(([name, blob]) => [name, URL.createObjectURL(blob)])
  );
  return {
    blobs,
    urls: { ...assets, ...Object.fromEntries(created) },
    missing: names.length - blobs.size,
    release: () => {
      for (const url of created.values()) URL.revokeObjectURL(url);
    },
  };
}
