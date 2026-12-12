/**
 * 開いている下書きの置き場をタブが握る (ADR 0113 決定 2)。
 *
 * Web Locks (`navigator.locks`) を使う。ページが閉じれば (落ちても) ブラウザが放すので、
 * 「どのタブにも開かれていない下書き」を確実に見分けられる。
 *
 * - 保存前の新規の置き場は**排他**で握る。1 つの置き場を書くのは 1 つのタブだけ
 * - 保存済みの作品の置き場は**共有**で握る。2 つ目のタブで開いても断らない (同じ作品を
 *   2 つのタブで書くことは ADR 0106 が扱う)。掃除から守るためだけに握る
 *
 * Web Locks が無い・使えない環境では「誰も握っていない」とみなし、握るのは常に通す。
 * 編集は止めない (ADR 0113 より前の振る舞いへ倒れる)。
 */

/** ロックの名前の接頭辞。後ろに下書きの置き場のキー (`draftKey`) が付く。 */
const LOCK_PREFIX = "p5stage-draft:";

export type DraftLockMode = "exclusive" | "shared";

/** `navigator.locks` のうち使う分 (差し替えはテスト用)。 */
export interface LockManagerLike {
  request(
    name: string,
    options: { mode: DraftLockMode; ifAvailable: true },
    callback: (lock: unknown) => Promise<void> | void
  ): Promise<unknown>;
  query(): Promise<{ held?: readonly { name?: string }[] }>;
}

function defaultLocks(): LockManagerLike | null {
  return typeof navigator !== "undefined" && "locks" in navigator
    ? (navigator.locks as unknown as LockManagerLike)
    : null;
}

export function draftLockName(key: string): string {
  return `${LOCK_PREFIX}${key}`;
}

/**
 * どこかのタブ (自分を含む) が握っている下書きの置き場のキー。
 *
 * 調べられなければ空 (誰も握っていない) とみなす。
 */
export async function heldDraftKeys(
  locks: LockManagerLike | null = defaultLocks()
): Promise<Set<string>> {
  const keys = new Set<string>();
  if (locks === null) return keys;
  try {
    const snapshot = await locks.query();
    for (const info of snapshot.held ?? []) {
      const name = info.name ?? "";
      if (name.startsWith(LOCK_PREFIX))
        keys.add(name.slice(LOCK_PREFIX.length));
    }
  } catch {
    // 調べられない環境。握っているものは無いとみなす。
  }
  return keys;
}

interface Held {
  readonly key: string;
  readonly mode: DraftLockMode;
  readonly release: () => void;
}

/** 1 つのタブが握る、ただ 1 つの置き場。握り替えると前の置き場は放す。 */
export class DraftLock {
  readonly #locks: LockManagerLike | null;
  #held: Held | null = null;
  /** bfcache に入る間だけ放した置き場。戻ったら握り直す。 */
  #suspended: { key: string; mode: DraftLockMode } | null = null;

  constructor(locks: LockManagerLike | null = defaultLocks()) {
    this.#locks = locks;
  }

  /** 握っている置き場のキー。 */
  get key(): string | null {
    return this.#held?.key ?? null;
  }

  /**
   * 置き場を握る。握れたら true、他のタブが握っていれば false。
   *
   * 握るまで待たない (`ifAvailable`)。待つと、他のタブが閉じるまでエディタが開かない。
   */
  async hold(key: string, mode: DraftLockMode): Promise<boolean> {
    if (this.#held?.key === key && this.#held.mode === mode) return true;
    this.release();
    const locks = this.#locks;
    if (locks === null) {
      this.#held = { key, mode, release: () => undefined };
      return true;
    }
    return new Promise<boolean>((resolve) => {
      locks
        .request(draftLockName(key), { mode, ifAvailable: true }, (lock) => {
          if (lock === null) {
            resolve(false);
            return;
          }
          // 返した Promise が解決するまでロックは握られたまま。放すのは release()。
          return new Promise<void>((release) => {
            this.#held = { key, mode, release };
            resolve(true);
          });
        })
        .catch(() => {
          // 使えない環境 (不透明なオリジンなど)。握れたものとして編集を続ける。
          this.#held = { key, mode, release: () => undefined };
          resolve(true);
        });
    });
  }

  /** 放す。握っていなければ何もしない。 */
  release(): void {
    const held = this.#held;
    this.#held = null;
    held?.release();
  }

  /**
   * ページの bfcache への出入りに合わせて放し・握り直す。
   *
   * ロックを握ったページが bfcache に入れるかはブラウザで違うので、入るとき
   * (`pagehide` の `persisted`) にこちらから放して揃える。戻ったとき (`pageshow` の
   * `persisted`) に握り直せなければ、留守の間に別のタブがその置き場を開いた。
   * `onLost` で別の置き場へ移ってもらう。
   */
  followPageLifecycle(
    target: Pick<Window, "addEventListener">,
    onLost: (key: string) => void
  ): void {
    target.addEventListener("pagehide", (event) => {
      if (!(event as PageTransitionEvent).persisted || this.#held === null) {
        return;
      }
      this.#suspended = { key: this.#held.key, mode: this.#held.mode };
      this.release();
    });
    target.addEventListener("pageshow", (event) => {
      const suspended = this.#suspended;
      if (!(event as PageTransitionEvent).persisted || suspended === null) {
        return;
      }
      this.#suspended = null;
      void this.hold(suspended.key, suspended.mode).then((held) => {
        if (!held) onLost(suspended.key);
      });
    });
  }
}
