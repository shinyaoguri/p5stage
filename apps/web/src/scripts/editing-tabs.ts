/**
 * 同じ作品を、同じブラウザの別のタブでも編集しているかを見張る (#737 / ADR 0113 の追記)。
 *
 * タブは作品を開いている間、**自分だけの名前のロック** (`接頭辞 + 作品 ID + タブの ID`) を
 * Web Locks で握る。ほかに同じ作品のロックがあるかは `query()` で分かる。
 *
 * - **増えたこと**は、開いた側が BroadcastChannel で声を掛ける。聞いた側は数え直すだけで、
 *   メッセージの中身には頼らない
 * - **減ったこと**は、相手のロックが空くのを待って知る。閉じても落ちてもブラウザが放すので、
 *   別れの知らせが要らず、ポーリングもしない
 *
 * 下書きの置き場のロック (`draft/draft-lock.ts`) とは名前を分ける。あちらは作品ごとに 1 つの
 * 名前を共有で握るので、減るのを待つには排他で並ぶしかなく、並んでいる間は次に開くタブが
 * 握れなくなる。
 *
 * Web Locks か BroadcastChannel が使えない環境では、知らせないだけで編集は変わらない。
 */

const PREFIX = "p5stage-editing:";

/** `navigator.locks` のうち使う分 (差し替えはテスト用)。 */
export interface EditingLocks {
  request(
    name: string,
    options: { mode: "exclusive" | "shared"; signal: AbortSignal },
    callback: () => Promise<void> | void
  ): Promise<unknown>;
  query(): Promise<{
    held?: readonly { name?: string }[];
  }>;
}

/** `BroadcastChannel` のうち使う分 (差し替えはテスト用)。 */
export interface EditingChannel {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface EditingTabsOptions {
  /** 別のタブでも開いている (true)・自分だけになった (false)。変わったときだけ呼ぶ。 */
  onChange(shared: boolean): void;
  readonly locks?: EditingLocks | null;
  readonly openChannel?: (name: string) => EditingChannel;
}

function defaultLocks(): EditingLocks | null {
  return typeof navigator !== "undefined" && "locks" in navigator
    ? (navigator.locks as unknown as EditingLocks)
    : null;
}

export class EditingTabs {
  readonly #onChange: (shared: boolean) => void;
  readonly #locks: EditingLocks | null;
  readonly #openChannel: (name: string) => EditingChannel;
  #sketchId: string | null = null;
  /** 今の作品の見張り。止めると、ロックも待ち合わせもまとめて手放す。 */
  #watch: AbortController | null = null;
  #shared = false;

  constructor(options: EditingTabsOptions) {
    this.#onChange = options.onChange;
    this.#locks = options.locks === undefined ? defaultLocks() : options.locks;
    this.#openChannel =
      options.openChannel ?? ((name) => new BroadcastChannel(name));
  }

  /** このタブで編集している作品を決める。保存前の新規や、編集できない作品なら null。 */
  follow(sketchId: string | null): void {
    if (sketchId === this.#sketchId) return;
    this.#sketchId = sketchId;
    this.#stop();
    this.#start();
  }

  /**
   * bfcache に入る間は数えられる側から抜け、戻ったら数え直す。閉じたのと同じに見えるタブが
   * 「開いている」と数えられないようにする (`DraftLock.followPageLifecycle` と同じ作法)。
   */
  followPageLifecycle(target: Pick<Window, "addEventListener">): void {
    target.addEventListener("pagehide", (event) => {
      if ((event as PageTransitionEvent).persisted) this.#stop();
    });
    target.addEventListener("pageshow", (event) => {
      if ((event as PageTransitionEvent).persisted) this.#start();
    });
  }

  #stop(): void {
    this.#watch?.abort();
    this.#watch = null;
    this.#setShared(false);
  }

  #start(): void {
    const locks = this.#locks;
    if (locks === null || this.#sketchId === null || this.#watch !== null) {
      return;
    }
    const name = `${PREFIX}${this.#sketchId}`;
    let channel: EditingChannel;
    try {
      channel = this.#openChannel(name);
    } catch {
      return;
    }
    const watch = new AbortController();
    const { signal } = watch;
    this.#watch = watch;
    signal.addEventListener("abort", () => channel.close());

    const own = `${name}:${crypto.randomUUID()}`;
    /** 空くのを待っている、ほかのタブのロック。 */
    const others = new Set<string>();

    const waitUntilGone = async (other: string) => {
      try {
        await locks.request(other, { mode: "shared", signal }, () => undefined);
      } catch {
        // 見張りをやめたか、待てない環境。下で外す。
      }
      if (signal.aborted) return;
      others.delete(other);
      this.#setShared(others.size > 0);
    };

    const look = async () => {
      const { held = [] } = await locks.query();
      if (signal.aborted) return;
      for (const lock of held) {
        const other = lock.name ?? "";
        if (!other.startsWith(`${name}:`)) continue;
        if (other === own || others.has(other)) continue;
        others.add(other);
        void waitUntilGone(other);
      }
      this.#setShared(others.size > 0);
    };
    const recount = () => void look().catch(() => undefined);

    channel.onmessage = recount;
    locks
      .request(own, { mode: "exclusive", signal }, () => {
        // 握れたのと入れ違いに見張りをやめた。すぐ返す。
        if (signal.aborted) return;
        // 握ってから声を掛ける。逆にすると、聞いた側が数えたときにまだ居ない。
        channel.postMessage(null);
        recount();
        // 返した Promise が解決するまで握ったまま。
        return new Promise<void>((release) => {
          signal.addEventListener("abort", () => release());
        });
      })
      .catch(() => undefined);
  }

  #setShared(shared: boolean): void {
    if (shared === this.#shared) return;
    this.#shared = shared;
    this.#onChange(shared);
  }
}
