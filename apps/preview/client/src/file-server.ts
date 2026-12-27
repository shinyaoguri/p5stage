/**
 * スケッチのファイルを、実行する文書へどう配るか (ADR 0096)。
 *
 * 2 通りある:
 *
 * - **Service Worker** (既定): ファイルを Service Worker (`../sw.ts`) のメモリへ渡し、
 *   `/runner/files/<ランナー>/<世代>/<名前>` で答えてもらう。スケッチの文書には `<base>` で
 *   このフォルダを指させるので、ファイルの中の相対参照 (module の `import`・CSS の `@import`・
 *   `new Worker` など) がブラウザ標準の解決でそのまま通る
 * - **blob URL** (後退先): ADR 0007 の当初の配り方。Service Worker が使えないとき
 *   (Firefox のプライベートウィンドウ・登録の失敗・制御が取れない) に使う。blob URL には
 *   階層が無いので、ファイルの中の相対参照は解決できない
 *
 * ファイルを Cache API や IndexedDB に置かないのは、preview オリジンのストレージを共有する
 * 他のスケッチ (別のタブで動く他人の作品) から、作者の未保存のコードが読めてしまうため
 * (ADR 0007 — スケッチ同士は互いの Storage を読める)。
 */

import type { AssetUrls, SketchFiles } from "@p5stage/shared";

import { mimeForFileName } from "./mime";
import {
  MESSAGE_TYPES,
  RUNNER_PATH,
  SERVICE_WORKER_URL,
  buildEntries,
  fileUrl,
  generationBaseUrl,
  generationKey,
  type Entry,
} from "./sw-protocol";

/** Service Worker の制御が取れるまで待つ上限。過ぎたら blob の配り方に倒す。 */
export const CONTROL_TIMEOUT_MS = 3000;

/** Service Worker がファイルを受け取ったと答えるまで待つ上限。 */
const PUT_TIMEOUT_MS = 2000;

/** 1 回の実行に使うファイルの配り先。 */
export interface PreparedFiles {
  /**
   * `index.html` の参照を書き換える先 (ファイル名 → 実行時 URL)。
   * `<base>` で解決できる配り方では空 — 書き換えずにおくと、文書に残る名前も
   * エラーの案内も作者が書いたとおりになる。
   */
  readonly rewriteUrls: ReadonlyMap<string, string>;
  /**
   * ブリッジ (fetch / src の振り替え) に知らせる、スケッチのファイルの在りか。
   * ブリッジは「スケッチに同じ名前のファイルがあるか」もこれで判断する (#229)。
   */
  readonly servedUrls: ReadonlyMap<string, string>;
  /** スケッチの文書に差し込む `<base href>`。差し込まないなら null。 */
  readonly baseHref: string | null;
}

export interface FileServer {
  /** どちらの配り方か (テスト・調査用)。 */
  readonly kind: "service-worker" | "blob";
  prepare(
    generation: number,
    files: SketchFiles,
    assets: AssetUrls,
    /** 上演の前に手元へ揃えた素材 (#835)。 */
    stored?: ReadonlyMap<string, Blob>
  ): Promise<PreparedFiles>;
  /** その世代の配り先を片付ける。何度呼んでもよい。 */
  release(generation: number): void;
}

/** ADR 0007 の当初の配り方。 */
export class BlobFileServer implements FileServer {
  readonly kind = "blob";
  readonly #urls = new Map<number, Map<string, string>>();

  prepare(generation: number, files: SketchFiles): Promise<PreparedFiles> {
    const urls = new Map<string, string>();
    for (const [name, content] of Object.entries(files)) {
      const blob = new Blob([content], { type: mimeForFileName(name) });
      urls.set(name, URL.createObjectURL(blob));
    }
    this.#urls.set(generation, urls);
    return Promise.resolve({
      rewriteUrls: urls,
      servedUrls: urls,
      baseHref: null,
    });
  }

  release(generation: number): void {
    const urls = this.#urls.get(generation);
    if (urls === undefined) return;
    this.#urls.delete(generation);
    for (const url of urls.values()) URL.revokeObjectURL(url);
  }
}

/** Service Worker のメモリから、階層のある URL で配る。 */
export class ServiceWorkerFileServer implements FileServer {
  readonly kind = "service-worker";
  readonly #container: ServiceWorkerContainer;
  readonly #runnerId: string;
  readonly #origin: string;
  /** 世代 → Service Worker へ渡した一覧。Service Worker がメモリを失ったときに渡し直す。 */
  readonly #entries = new Map<number, [string, Entry][]>();

  constructor(
    container: ServiceWorkerContainer,
    runnerId: string,
    origin: string
  ) {
    this.#container = container;
    this.#runnerId = runnerId;
    this.#origin = origin;

    container.addEventListener("message", (event: MessageEvent) => {
      const data = event.data as { type?: unknown; key?: unknown } | null;
      if (data?.type !== MESSAGE_TYPES.request) return;
      const port = event.ports[0];
      if (port === undefined) return;
      // 自分の世代でなければ答えない (持ち主の別のランナーが答える)。
      for (const [generation, entries] of this.#entries) {
        if (generationKey(this.#runnerId, generation) === data.key) {
          port.postMessage(entries);
          return;
        }
      }
    });
  }

  async prepare(
    generation: number,
    files: SketchFiles,
    assets: AssetUrls,
    stored?: ReadonlyMap<string, Blob>
  ): Promise<PreparedFiles> {
    const entries = buildEntries(files, assets, stored);
    this.#entries.set(generation, entries);
    await this.#put(generationKey(this.#runnerId, generation), entries);

    const base = generationBaseUrl(this.#origin, this.#runnerId, generation);
    const servedUrls = new Map<string, string>();
    for (const name of Object.keys(files)) {
      servedUrls.set(name, fileUrl(base, name));
    }
    return { rewriteUrls: new Map(), servedUrls, baseHref: base };
  }

  release(generation: number): void {
    if (!this.#entries.delete(generation)) return;
    this.#container.controller?.postMessage({
      type: MESSAGE_TYPES.drop,
      key: generationKey(this.#runnerId, generation),
    });
  }

  /**
   * Service Worker へ渡し、受け取ったと答えるまで待つ。答えが無くても先へ進む —
   * 取りこぼした分は、Service Worker が頼まれたときに問い合わせてくる。
   */
  #put(key: string, entries: [string, Entry][]): Promise<void> {
    const controller = this.#container.controller;
    if (controller === null) return Promise.resolve();
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      controller.postMessage({ type: MESSAGE_TYPES.put, key, entries }, [
        channel.port2,
      ]);
      setTimeout(resolve, PUT_TIMEOUT_MS);
    });
  }
}

/** 文書が Service Worker の制御下に入るまで待つ。上限を過ぎたら false。 */
async function waitForControl(
  container: ServiceWorkerContainer,
  timeoutMs: number
): Promise<boolean> {
  if (container.controller !== null) return true;

  const controlled = new Promise<boolean>((resolve) => {
    container.addEventListener("controllerchange", () => resolve(true), {
      once: true,
    });
  });
  // 既に動いている版がある (強制再読み込みなど) なら、取り込み直してもらう。
  // 初めての登録なら activate の `clients.claim` が同じことをする。
  void container.ready.then((ready) =>
    ready.active?.postMessage({ type: MESSAGE_TYPES.claim })
  );

  const timeout = new Promise<boolean>((resolve) => {
    setTimeout(() => resolve(false), timeoutMs);
  });
  return Promise.race([controlled, timeout]);
}

/**
 * 使える配り方を選ぶ。Service Worker が使えなければ blob に倒し、その理由を返す。
 *
 * 失敗しても例外にしない — 配り方が劣るだけで、スケッチ自体は動かせる。
 */
export async function createFileServer(): Promise<{
  server: FileServer;
  fallbackReason: string | null;
}> {
  const container = (
    navigator as Navigator & { serviceWorker?: ServiceWorkerContainer }
  ).serviceWorker;
  if (container === undefined) {
    return {
      server: new BlobFileServer(),
      fallbackReason: "このブラウザでは Service Worker が使えません",
    };
  }

  try {
    await container.register(SERVICE_WORKER_URL, { scope: RUNNER_PATH });
    if (!(await waitForControl(container, CONTROL_TIMEOUT_MS))) {
      return {
        server: new BlobFileServer(),
        fallbackReason: "Service Worker の制御が得られませんでした",
      };
    }
  } catch (error) {
    return {
      server: new BlobFileServer(),
      fallbackReason: `Service Worker を登録できませんでした: ${String(error)}`,
    };
  }

  return {
    server: new ServiceWorkerFileServer(
      container,
      crypto.randomUUID(),
      window.location.origin
    ),
    fallbackReason: null,
  };
}
