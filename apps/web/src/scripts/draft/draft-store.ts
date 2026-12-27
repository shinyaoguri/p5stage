/**
 * ドラフトの永続化。
 *
 * 保存先は設定と同じ IndexedDB (storage/idb-store.ts) の `drafts` ストア。
 * 作品ごとに 1 つ (#168)、まだ保存していない新規の作品は新規ごとに 1 つ持つ
 * (`draftKey` — ADR 0113 決定 1)。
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
 * 保存済みの作品の置き場は、同じ作品を開いたタブの間で共有している (ADR 0113 決定 2)。
 * 保存が通った後の破棄 (`discardSaved`) は、置き場の下書きがこのタブの分か、保存できた
 * 中身と同じときだけ消す (#947)。別のタブがまだ保存していない変更を書いていれば残す。
 *
 * 保存できない環境 (IndexedDB が無効・容量超過) でも編集は続けられる。
 * 失敗は投げずに `onError` で伝え、次の変更でまた試みる。
 */

import { sameSketchFiles } from "../sketch/same-files";
import { createStore, type Store } from "../storage/idb-store";
import {
  createNewDraftId,
  draftKey,
  isDraftKey,
  LEGACY_NEW_DRAFT_KEY,
  newDraftIdFromKey,
  parseDraft,
  planDraftCleanup,
  slotSketchId,
  type DerivedFrom,
  type DraftEntry,
  type DraftSlot,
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
async function migrateLegacyDraft(
  store: Store<unknown>,
  newId: () => string
): Promise<void> {
  const legacy = await store.get(LEGACY_DRAFT_KEY);
  if (legacy === undefined) return;

  const draft = parseDraft(legacy);
  if (draft !== null) {
    const key = draftKey(
      draft.sketchId === null
        ? { newId: newId() }
        : { sketchId: draft.sketchId }
    );
    if ((await store.get(key)) === undefined) await store.put(key, draft);
  }
  await store.delete(LEGACY_DRAFT_KEY);
}

/**
 * ADR 0113 より前の、保存前の新規の 1 枚 (`new`) を新規ごとのキーへ移す。
 *
 * 新しい ID を振って移すので、どのタブにも開かれていない新規の下書きになる。何も
 * 付けない `/edit` が最新の取り残しとして戻す (ADR 0113 決定 5)。読めないものは消す。
 */
async function migrateLegacyNewDraft(
  store: Store<unknown>,
  newId: () => string
): Promise<void> {
  const legacy = await store.get(LEGACY_NEW_DRAFT_KEY);
  if (legacy === undefined) return;

  const draft = parseDraft(legacy);
  if (draft !== null && draft.sketchId === null) {
    await store.put(draftKey({ newId: newId() }), draft);
  }
  await store.delete(LEGACY_NEW_DRAFT_KEY);
}

/** 保存先ごとの、移し替えの鎖。 */
const migrations = new WeakMap<Store<unknown>, Promise<void>>();

/**
 * 古い形の下書きを今の形へ移す。移せなくても投げない (次の起動でまた試みる)。
 *
 * 起動時は読み込み (`loadDraft`) と取り残しの検索 (`findLatestNewDraft`) が同時に走る。
 * 移し替えを重ねると、同じ古い 1 枚が 2 つの新しい ID へ写る。保存先ごとに 1 本の鎖に
 * つなぎ、後の回は前の回が消した後を見るようにする。
 */
function migrateLegacyDrafts(
  store: Store<unknown>,
  newId: () => string = createNewDraftId
): Promise<void> {
  const previous = migrations.get(store) ?? Promise.resolve();
  const next = previous.then(async () => {
    try {
      await migrateLegacyDraft(store, newId);
      await migrateLegacyNewDraft(store, newId);
    } catch {
      // 移せなくても、今の形のキーにある下書きは読める。
    }
  });
  migrations.set(store, next);
  return next;
}

/**
 * その置き場の下書きを読む。無いか読めなければ null。
 *
 * 読めない環境でも既定のテンプレートで始められるようにする。ドラフトは
 * あくまで前回の続きで、読めないことがエディタを開けない理由にはならない。
 *
 * キーと中身の作品が食い違うものは採らない。別の作品の中身として復元すると、
 * そのまま保存したときに上書きしてしまう。
 */
export async function loadDraft(
  slot: DraftSlot,
  store: Store<unknown> = defaultStore
): Promise<SketchDraft | null> {
  await migrateLegacyDrafts(store);
  try {
    const draft = parseDraft(await store.get(draftKey(slot)));
    return draft !== null && draft.sketchId === slotSketchId(slot)
      ? draft
      : null;
  } catch {
    return null;
  }
}

/**
 * 保存前の新規の下書きのうち、`held` (どこかのタブが開いている置き場のキー) に無いもので
 * 最も新しいもの。無ければ null。
 *
 * 何も付けない `/edit` が、閉じたタブの書きかけを戻すのに使う (ADR 0113 決定 5)。
 * 中身が保存済みの作品を名乗るもの (キーと食い違う) は採らない。
 *
 * `lesson` を渡すと、その回でその教材を書き換えている下書きだけを探す (#1425)。渡さなければ
 * 教材の下書きは除く — 白紙から書こうとした人に、教材の続きを出さない。
 */
export async function findLatestNewDraft(
  held: ReadonlySet<string>,
  store: Store<unknown> = defaultStore,
  lesson: Pick<DerivedFrom, "sketchId" | "collectionId"> | null = null
): Promise<{ readonly newId: string; readonly draft: SketchDraft } | null> {
  await migrateLegacyDrafts(store);
  try {
    let latest: { newId: string; draft: SketchDraft } | null = null;
    for (const [key, value] of await store.entries()) {
      const newId = newDraftIdFromKey(key);
      if (newId === null || held.has(key)) continue;
      const draft = parseDraft(value);
      if (draft === null || draft.sketchId !== null) continue;
      if (
        draft.derivedFrom?.sketchId !== lesson?.sketchId ||
        draft.derivedFrom?.collectionId !== lesson?.collectionId
      ) {
        continue;
      }
      if (
        latest === null ||
        draft.savedAt > latest.draft.savedAt ||
        // 同じ時刻ならキーで決める (毎回同じものを戻す)。
        (draft.savedAt === latest.draft.savedAt && newId < latest.newId)
      ) {
        latest = { newId, draft };
      }
    }
    return latest;
  } catch {
    return null;
  }
}

/**
 * 下書きを別の置き場へ写す。他のタブが握っている置き場を開こうとしたときに、中身を
 * 写した新しい置き場で開くのに使う (ADR 0113 決定 2)。失敗しても投げない。
 */
export async function copyDraft(
  draft: SketchDraft,
  to: DraftSlot,
  store: Store<unknown> = defaultStore
): Promise<void> {
  try {
    await store.put(draftKey(to), { ...draft, sketchId: slotSketchId(to) });
  } catch {
    // 写せなくても、中身は開いたタブのメモリにある。次の打鍵で書く。
  }
}

/**
 * 期限 (30 日) と件数 (20 件) を超えた下書きを消す (#168)。
 *
 * 起動時に**待たずに**走らせる。どこかのタブが開いている置き場 (`keep` — キーの集合) は
 * 消さない (ADR 0113 決定 2)。失敗しても投げない (消し残しは次の起動で再処理する)。
 */
export async function cleanupDrafts(
  options: {
    readonly now?: number;
    readonly keep?: ReadonlySet<string>;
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
      keep: options.keep,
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
  /** どの置き場の下書きか。中身の `sketchId` もこれで決まる。 */
  readonly slot: DraftSlot;
  /** 作品の名前 (#41 の 3)。 */
  readonly title?: string | null;
  /** 書き始めたときの版 (#168)。 */
  readonly baseRevision?: string | null;
  /** 書き換えている元の作品 (#1425)。 */
  readonly derivedFrom?: DerivedFrom | null;
}

interface PendingDraft {
  readonly key: string;
  readonly files: SketchDraft["files"];
  readonly activeFile: string;
  readonly sketchId: string | null;
  readonly title: string | null;
  readonly baseRevision: string | null;
  readonly derivedFrom: DerivedFrom | null;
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
  /**
   * 置き場のキーごとの、このタブの分の下書きの中身 (#947)。このタブが最後に書けた中身か、
   * 開いたときに戻した中身 (`adopt`)。保存が通った後に、置き場の下書きがこのタブの分かを
   * 見分ける (`discardSaved`)。
   */
  readonly #mine = new Map<string, SketchDraft["files"]>();

  constructor(options: DraftSaverOptions = {}) {
    this.#store = options.store ?? defaultStore;
    this.#onSaved = options.onSaved;
    this.#onError = options.onError;
  }

  /** 保存を予約する。連続して呼ばれた分は最後の 1 つにまとまる。 */
  save(
    files: SketchDraft["files"],
    activeFile: string,
    context: DraftContext
  ): void {
    // 予約中の分が別の置き場のものなら、先に書いてから差し替える。まとめると
    // 前の作品の変更が次の作品のキーへ書かれる (あるいは落ちる)。
    const key = draftKey(context.slot);
    if (this.#pending !== null && this.#pending.key !== key) {
      void this.flush();
    }

    this.#pending = {
      key,
      files,
      activeFile,
      sketchId: slotSketchId(context.slot),
      title: context.title ?? null,
      baseRevision: context.baseRevision ?? null,
      derivedFrom: context.derivedFrom ?? null,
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
    const { key, ...content } = pending;
    const draft: SketchDraft = { ...content, savedAt: Date.now() };
    return this.#enqueue(async () => {
      try {
        await this.#store.put(key, draft);
        this.#mine.set(key, draft.files);
        this.#onSaved?.(draft);
      } catch {
        this.#onError?.();
      }
    });
  }

  /**
   * その置き場の下書きを消す。
   *
   * 予約中の保存がその置き場のものなら一緒に捨てる (消した先から書き戻さない)。
   * 別の置き場の予約は残す。
   */
  discard(slot: DraftSlot): Promise<void> {
    const key = this.#dropPending(slot);
    return this.#enqueue(async () => {
      try {
        await this.#store.delete(key);
        this.#mine.delete(key);
      } catch {
        this.#onError?.();
      }
    });
  }

  /**
   * 開いたときに置き場から戻した下書きを、このタブの分として引き継ぐ (#947)。
   *
   * 戻した中身はこのタブの編集の起点で、保存が通れば (`discardSaved`) このタブが書いた
   * 下書きと同じく消してよい。まだ書いていないうちに保存が通っても、置き場に残さない。
   */
  adopt(slot: DraftSlot, draft: SketchDraft): void {
    this.#mine.set(draftKey(slot), draft.files);
  }

  /**
   * 保存が通った後に、その置き場の下書きを消す (#947)。`saved` はその保存が送った中身。
   *
   * 保存済みの作品の置き場は、同じ作品を開いたタブの間で共有している (ADR 0113 決定 2)。
   * 別のタブがまだ保存していない変更を書いていれば、それを消すと書きかけはそのタブの
   * メモリにしか無くなる。消すのは、置き場の下書きがこのタブの分 (最後に書けた中身か、
   * 開いたときに戻した中身) か、保存できた中身と同じときだけ。どちらも、消して失うものが
   * 無い。読むのと消すのは 1 つのトランザクションで行う (読んだ後に別のタブが書いた分を
   * 消さない)。読めない下書きは誰も開けないので消す。
   *
   * 予約中の保存は `discard` と同じく捨てる。保存が通って送っていない変更が無いなら、
   * 予約の中身は保存できた中身と同じ。
   */
  discardSaved(slot: DraftSlot, saved: SketchDraft["files"]): Promise<void> {
    const key = this.#dropPending(slot);
    return this.#enqueue(async () => {
      // 鎖の手前の書き込みが着地した後に見る (最後に書けた中身がそこで決まる)。
      const mine = this.#mine.get(key);
      try {
        const deleted = await this.#store.deleteIf(key, (value) => {
          const stored = parseDraft(value);
          return (
            stored === null ||
            (mine !== undefined && sameSketchFiles(stored.files, mine)) ||
            sameSketchFiles(stored.files, saved)
          );
        });
        if (deleted) this.#mine.delete(key);
      } catch {
        this.#onError?.();
      }
    });
  }

  /** その置き場の予約中の保存を捨てる (消した先から書き戻さない)。置き場のキーを返す。 */
  #dropPending(slot: DraftSlot): string {
    const key = draftKey(slot);
    if (this.#pending !== null && this.#pending.key === key) {
      this.#clearTimers();
      this.#pending = null;
    }
    return key;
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
