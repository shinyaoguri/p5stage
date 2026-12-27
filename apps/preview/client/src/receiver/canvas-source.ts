/**
 * 主の窓で動いている作品の canvas を、出力窓の受け側から探す (#1213 / ADR 0081 決定 4)。
 *
 * 受け側 (出力窓の中の iframe) と作品は同じ使い捨てのオリジンにあり、次の順に辿れる。
 *
 *   受け側 → parent (出力窓) → opener (cast の画面) → 主の窓のランナー → 作品の文書
 *
 * **作品の文書の関数は 1 つも呼ばない。** 作品は自分の文書の prototype を書き換えられるので、
 * 相手のメソッドやアクセサを通すと、受け側が他者のコードを自分の文脈で動かすことになる。
 * 値はすべて、受け側の文書が持つネイティブのアクセサを `call` して読む。
 */

/** prototype のアクセサを取り出す。ネイティブの関数なので、別の文書の要素にも使える。 */
function getter<T>(owner: object, name: string): (target: unknown) => T {
  const get = Object.getOwnPropertyDescriptor(owner, name)?.get;
  if (get === undefined) throw new Error(`${name} のアクセサがありません`);
  return (target) => get.call(target) as T;
}

/** canvas の大きさ (画素)。 */
export interface SourceSize {
  readonly width: number;
  readonly height: number;
}

/** 受け側の文書のアクセサ一式。 */
export interface NativeAccess {
  /** 窓の文書。別オリジンの窓では投げる。 */
  documentOf(view: unknown): unknown;
  /** 文書の中の要素。 */
  select(doc: unknown, selector: string): readonly unknown[];
  /** iframe の文書。別オリジンなら null。 */
  frameDocument(frame: unknown): unknown;
  size(canvas: unknown): SourceSize;
  /** 描かれる箱を持つか (`createGraphics` の canvas は `display: none`)。 */
  visible(element: unknown): boolean;
  /** 見せている iframe か。ランナーは次の実行を、`visibility: hidden` の iframe で用意する。 */
  shown(frame: unknown): boolean;
  connected(element: unknown): boolean;
}

export function nativeAccess(): NativeAccess {
  // `document` は prototype ではなく窓そのものが持つ (書き換えられない属性)。
  const documentOf = getter<unknown>(window, "document");
  const frameDocument = getter<unknown>(
    HTMLIFrameElement.prototype,
    "contentDocument"
  );
  const width = getter<number>(HTMLCanvasElement.prototype, "width");
  const height = getter<number>(HTMLCanvasElement.prototype, "height");
  const connected = getter<boolean>(Node.prototype, "isConnected");
  const querySelectorAll = Document.prototype.querySelectorAll;
  const checkVisibility = Element.prototype.checkVisibility;
  const length = getter<number>(NodeList.prototype, "length");
  const item = NodeList.prototype.item;
  return {
    documentOf,
    frameDocument,
    connected,
    select(doc, selector) {
      const list = querySelectorAll.call(doc as Document, selector);
      return Array.from({ length: length(list) }, (_, index) =>
        item.call(list, index)
      );
    },
    size: (canvas) => ({ width: width(canvas), height: height(canvas) }),
    visible: (element) => checkVisibility.call(element as Element),
    shown: (frame) =>
      checkVisibility.call(frame as Element, { visibilityProperty: true }),
  };
}

/** 窓の中の窓を番号で辿るための最小の形。 */
export interface WindowTree {
  readonly length: number;
  readonly [index: number]: unknown;
}

/**
 * 映す canvas を選ぶ。見えているもののうち、いちばん大きいもの (サムネイルの `capture.ts` と
 * 同じ考え方)。無ければ null。
 *
 * `opener` の中の窓のうち、文書を読めるのは自分と同じ使い捨てのオリジンの窓、つまり主の窓の
 * ランナーだけ。何番目にあるかには頼らない。
 */
export function findSourceCanvas(
  opener: WindowTree,
  access: NativeAccess
): HTMLCanvasElement | null {
  let best: unknown = null;
  let bestArea = 0;
  for (let index = 0; index < opener.length; index += 1) {
    let runner: unknown;
    try {
      runner = access.documentOf(opener[index]);
    } catch {
      continue;
    }
    for (const frame of access.select(runner, "iframe")) {
      if (!access.shown(frame)) continue;
      const doc = access.frameDocument(frame);
      if (doc === null) continue;
      for (const canvas of access.select(doc, "canvas")) {
        const { width, height } = access.size(canvas);
        if (width * height <= bestArea || !access.visible(canvas)) continue;
        best = canvas;
        bestArea = width * height;
      }
    }
  }
  return best as HTMLCanvasElement | null;
}

/** 選び直す間隔 (描画の回数)。作品の文書を毎回たどらない。 */
export const RESELECT_FRAMES = 30;

/** 今映す canvas を覚え、外れたときと一定の間隔で選び直す。 */
export class CanvasSource {
  readonly #opener: WindowTree;
  readonly #access: NativeAccess;
  #canvas: HTMLCanvasElement | null = null;
  #age = 0;

  constructor(opener: WindowTree, access: NativeAccess = nativeAccess()) {
    this.#opener = opener;
    this.#access = access;
  }

  current(): { canvas: HTMLCanvasElement; size: SourceSize } | null {
    this.#age += 1;
    if (
      this.#canvas === null ||
      this.#age >= RESELECT_FRAMES ||
      !this.#access.connected(this.#canvas)
    ) {
      this.#canvas = findSourceCanvas(this.#opener, this.#access);
      this.#age = 0;
    }
    if (this.#canvas === null) return null;
    const size = this.#access.size(this.#canvas);
    return size.width > 0 && size.height > 0
      ? { canvas: this.#canvas, size }
      : null;
  }
}
