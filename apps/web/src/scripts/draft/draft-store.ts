/**
 * ドラフトの永続化。
 *
 * 保存先は設定と同じ IndexedDB (storage/idb-store.ts) の `drafts` ストア。
 * 作品ごとに 1 つ、まだ保存していない新規の作品は 1 つ持つ (`draftKey` — #168)。
 *
 * 設定の保存 (SettingsSaver) との違いは 2 つある。
 *
 * - **最長待ち時間を持つ**。ドラフトを書くきっかけは打鍵で、間引きの期限を
 *   延ばし続けると「書き続けている間は一度も保存されない」になる。手が止まる
 *   のを待たずに、最初の変更から `MAX_SAVE_DELAY_MS` で一度は書く
 * - **書き込みを直列にする**。破棄 (`discard`) と間引き保存が重なると、消した
 *   直後に飛んでいた書き込みが着地してドラフトが甦る。put / delete を 1 本の
 *   鎖につないで、呼んだ順に着地させる
 *
 * 保存できない環境 (IndexedDB が無効・容量超過) でも編集は続けられる。
 * 失敗は投げずに `onError` で伝え、次の変更でまた試みる。
 */

import { createStore, type Store } from "../storage/idb-store";
import {
  draftKey,
  isDraftKey,
  parseDraft,
  planDraftCleanup,
  type DraftEntry,
  type SketchDraft,
} from "./draft";

/**
 * Phase 2 までのキー。下書きを 1 本しか持たなかった頃の置き場。
 *
 * 起動時に一度だけ、中身の `sketchId` を見て作品ごとのキーへ移す (`loadDraft`)。
 */
const LEGACY_DRAFT_KEY = "current";

/** 打鍵が止まってから書くまで。 */
const SAVE_DELAY_MS = 700;

/** 最初の変更から、遅くともここまでには書く。 */
const MAX_SAVE_DELAY_MS = 3000;

const defaultStore = createStore<unknown>("drafts");

/**
 * 古い形 (`current` の 1 本) の下書きを、作品ごとのキーへ移す。
 *
 * 移す先に既に下書きがあれば、そちらの方が新しい形で書かれたものなので残す。
 * 読めない下書きは移さずに消す (移しても誰も開けない)。
 */
async function migrateLegacyDraft(store: Store<unknown>): Promise<void> {
  const legacy = await store.get(LEGACY_DRAFT_KEY);
  if (legacy === undefined) return;

  const draft = parseDraft(legacy);
  if (draft !== null) {
    const key = draftKey(draft.sketchId);
    if ((await store.get(key)) === undefined) await store.put(key, draft);
  }
  await store.delete(LEGACY_DRAFT_KEY);
}

/**
 * その作品の下書きを読む。無いか読めなければ null。`sketchId` が null なら新規の 1 枚。
 *
 * 読めない環境でも既定のテンプレートで始められるようにする。ドラフトは
 * あくまで前回の続きで、読めないことがエディタを開けない理由にはならない。
 *
 * キーと中身の作品が食い違うものは採らない。別の作品の中身として復元すると、
 * そのまま保存したときに上書きしてしまう。
 */
export async function loadDraft(
  sketchId: string | null,
  store: Store<unknown> = defaultStore
): Promise<SketchDraft | null> {
  try {
    await migrateLegacyDraft(store);
  } catch {
    // 移せなくても、作品ごとのキーにある下書きは読める。次の起動でまた試みる。
  }
  try {
    const draft = parseDraft(await store.get(draftKey(sketchId)));
    return draft !== null && draft.sketchId === sketchId ? draft : null;
  } catch {
    return null;
  }
}

/**
 * 期限 (30 日) と件数 (20 件) を超えた下書きを消す (#168)。
 *
 * 起動時に**待たずに**走らせる。今開いている作品の下書き (`keep`) は消さない。
 * 失敗しても投げない (消し残しは次の起動で再処理する)。
 */
export async function cleanupDrafts(
  options: {
    readonly now?: number;
    readonly keep?: string | null;
    readonly store?: Store<unknown>;
  } = {}
): Promise<void> {
  const store = options.store ?? defaultStore;
  try {
    const entries: DraftEntry[] = (await store.entries())
      .filter(([key]) => isDraftKey(key))
      .map(([key, value]) => ({
        key,
        savedAt: parseDraft(value)?.savedAt ?? null,
      }));
    const doomed = planDraftCleanup(entries, options.now ?? Date.now(), {
      keep: options.keep === undefined ? null : draftKey(options.keep),
    });
    for (const key of doomed) await store.delete(key);
  } catch {
    // 掃除できなくても編集は続けられる。
  }
}

export interface DraftSaverOptions {
  /** 書けた。復元できる状態になったことを人に伝えるために使う。 */
  onSaved?(draft: SketchDraft): void;
  /** 書けなかった。編集は続けられるので、止めるのではなく伝えるだけ。 */
  onError?(): void;
  /** 保存先 (差し替えはテスト用)。 */
  store?: Store<unknown>;
}

/**
 * ファイル以外の付随情報。
 *
 * どれも `string | null` なので、位置引数で並べると渡し違えても型で気付けない。
 * 名前で渡す形にしておく。
 */
export interface DraftContext {
  /** どの作品の下書きか。まだ保存していなければ null。置き場のキーもこれで決まる。 */
  readonly sketchId?: string | null;
  /** 作品の名前 (#41 の 3)。 */
  readonly title?: string | null;
  /** 書き始めたときの版 (#168)。 */
  readonly baseRevision?: string | null;
}

interface PendingDraft {
  readonly files: SketchDraft["files"];
  readonly activeFile: string;
  readonly sketchId: string | null;
  readonly title: string | null;
  readonly baseRevision: string | null;
}

export class DraftSaver {
  readonly #store: Store<unknown>;
  readonly #onSaved: DraftSaverOptions["onSaved"];
  readonly #onError: DraftSaverOptions["onError"];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #maxTimer: ReturnType<typeof setTimeout> | null = null;
  #pending: PendingDraft | null = null;
  /** 書き込みを呼ばれた順に着地させるための鎖。拒否はしない。 */
  #queue: Promise<void> = Promise.resolve();

  constructor(options: DraftSaverOptions = {}) {
    this.#store = options.store ?? defaultStore;
    this.#onSaved = options.onSaved;
    this.#onError = options.onError;
  }

  /** 保存を予約する。連続して呼ばれた分は最後の 1 つにまとまる。 */
  save(
    files: SketchDraft["files"],
    activeFile: string,
    context: DraftContext = {}
  ): void {
    // 予約中の分が別の作品のものなら、先に書いてから差し替える。まとめると
    // 前の作品の変更が次の作品のキーへ書かれる (あるいは落ちる)。
    const sketchId = context.sketchId ?? null;
    if (this.#pending !== null && this.#pending.sketchId !== sketchId) {
      void this.flush();
    }

    this.#pending = {
      files,
      activeFile,
      sketchId,
      title: context.title ?? null,
      baseRevision: context.baseRevision ?? null,
    };

    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.flush();
    }, SAVE_DELAY_MS);

    // 打鍵が続くかぎり上の期限は延び続ける。書き続けている人ほど保存されない
    // ことになるので、最初の変更から数えた期限を別に持つ。
    this.#maxTimer ??= setTimeout(() => {
      void this.flush();
    }, MAX_SAVE_DELAY_MS);
  }

  /** 予約を待たずに書く。失敗しても投げない (保存できないことは分岐の一つ)。 */
  flush(): Promise<void> {
    this.#clearTimers();
    const pending = this.#pending;
    if (pending === null) return this.#queue;
    this.#pending = null;

    // 時刻は書くと決めた瞬間に採る。予約した時刻を使うと、表示が実際の
    // 書き込みより古くなる。
    const draft: SketchDraft = { ...pending, savedAt: Date.now() };
    return this.#enqueue(async () => {
      try {
        await this.#store.put(draftKey(draft.sketchId), draft);
        this.#onSaved?.(draft);
      } catch {
        this.#onError?.();
      }
    });
  }

  /**
   * その作品の下書きを消す。`sketchId` が null なら新規の 1 枚。
   *
   * 予約中の保存がその作品のものなら一緒に捨てる (消した先から書き戻さない)。
   * 別の作品の予約は残す。
   */
  discard(sketchId: string | null): Promise<void> {
    if (this.#pending !== null && this.#pending.sketchId === sketchId) {
      this.#clearTimers();
      this.#pending = null;
    }
    return this.#enqueue(async () => {
      try {
        await this.#store.delete(draftKey(sketchId));
      } catch {
        this.#onError?.();
      }
    });
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    // task は自分で失敗を捕捉するので、鎖が拒否済みになることはない。
    this.#queue = this.#queue.then(task);
    return this.#queue;
  }

  #clearTimers(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#maxTimer !== null) {
      clearTimeout(this.#maxTimer);
      this.#maxTimer = null;
    }
  }
}
