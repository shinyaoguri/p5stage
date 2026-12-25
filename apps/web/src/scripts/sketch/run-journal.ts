/**
 * 受け取られるまでの版を、端末に残す (#1228 / ADR 1228)。
 *
 * タブごとに 1 つの**列**を持ち、`SketchSaver` の列が変わるたびに書き写す。タブを閉じる・
 * 読み直す・ブラウザが落ちると列だけが残り、次に同じ作品を開いたタブが引き継いで続きから送る。
 *
 * - 使っている列はタブが握る (Web Locks — `DraftLock`)。ほかのタブが使っている列は引き継がない。
 *   握れない環境で 2 つのタブが同じ列を送っても、保存の ID が同じなので版は重ならない
 * - 書くのは変わった分だけで、足す・消す・編集元を進めるを 1 つのトランザクションで行う。途中で
 *   落ちても、受け取られた版が残って編集元だけ古い、という形にはならない
 * - 書けなくても編集と保存は続ける。書けていないことは `onWritable` で知らせる
 */

import type { SketchFiles } from "@p5stage/shared";

import { DraftLock, heldDraftKeys } from "../draft/draft-lock";
import type { QueuedRun } from "./run-queue";
import {
  openRunStorage,
  type LaneRecord,
  type RunStorage,
} from "./run-storage";
import type { SavedGist } from "./sketch-saver";

/** 使うタブの無くなった列を残す期間。下書きと同じ (#168)。 */
const LANE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** 端末に残す列の姿。先頭の版は `gist.revision` の上に書かれている。 */
export interface RunLane {
  readonly sketchId: string;
  readonly gist: SavedGist;
  /** 編集元の版の中身。分からなければ null。 */
  readonly baseFiles: SketchFiles | null;
  readonly runs: readonly QueuedRun[];
  /** 最新の版と合わせた後、本人がまだ動かしても保存してもいないか。真なら勝手に送らない。 */
  readonly held: boolean;
}

/** ロックの名前。下書きの置き場のキーと重ならない接頭辞を付ける。 */
const lockKey = (laneId: string) => `runs:${laneId}`;

/** 1 つの列への書き込み。呼ばれた順に、間に合わなかった途中の姿は飛ばして書く。 */
class LaneWriter {
  readonly lock: DraftLock;
  readonly #id: string;
  readonly #storage: RunStorage;
  readonly #onWritable: (writable: boolean) => void;
  /** 書けている版の ID と、列の中の順番。 */
  #written: Map<string, number>;
  #nextSeq: number;
  #want: RunLane | null = null;
  #pending = false;
  #writing: Promise<void> | null = null;

  constructor(
    id: string,
    storage: RunStorage,
    lock: DraftLock,
    onWritable: (writable: boolean) => void,
    written: ReadonlyMap<string, number> = new Map()
  ) {
    this.#id = id;
    this.#storage = storage;
    this.lock = lock;
    this.#onWritable = onWritable;
    this.#written = new Map(written);
    this.#nextSeq = Math.max(-1, ...written.values()) + 1;
  }

  get wanted(): RunLane | null {
    return this.#want;
  }

  write(lane: RunLane | null): void {
    // 書いたことの無い列を消しに行かない。
    if (lane === null && this.#want === null && this.#written.size === 0) {
      return;
    }
    this.#want = lane;
    this.#pending = true;
    this.#writing ??= this.#drain().finally(() => {
      this.#writing = null;
    });
  }

  async settled(): Promise<void> {
    while (this.#writing !== null) await this.#writing;
  }

  async #drain(): Promise<void> {
    while (this.#pending) {
      this.#pending = false;
      try {
        await this.#put(this.#want);
        this.#onWritable(true);
      } catch {
        // トランザクションごと無かったことになる。次に列が変わったときに、差の全部を書き直す。
        // 空の列を消せなかっただけなら、失われるものは無い (残りは受け取り済みで、ID で分かる)。
        this.#onWritable(this.#want === null);
      }
    }
  }

  async #put(lane: RunLane | null): Promise<void> {
    const runs = lane?.runs ?? [];
    if (lane === null || runs.length === 0) {
      await this.#storage.remove([this.#id]);
      this.#written.clear();
      return;
    }
    // 端末にある列は必ず握られている、を保つ。握る前に書くと、別のタブが取り残しと見なす。
    await this.lock.hold(lockKey(this.#id), "exclusive");
    const next = new Map<string, number>();
    const added = [];
    let seq = this.#nextSeq;
    for (const run of runs) {
      const known = this.#written.get(run.id);
      next.set(run.id, known ?? seq);
      if (known !== undefined) continue;
      added.push({
        seq,
        id: run.id,
        files: run.files,
        ranAt: run.ranAt,
      });
      seq += 1;
    }
    await this.#storage.write(
      {
        id: this.#id,
        sketchId: lane.sketchId,
        gist: lane.gist,
        baseFiles: lane.baseFiles,
        held: lane.held,
        updatedAt: Date.now(),
      },
      added,
      [...this.#written].filter(([id]) => !next.has(id)).map(([, at]) => at)
    );
    this.#written = next;
    this.#nextSeq = seq;
  }
}

export interface RunJournalOptions {
  /** 端末に書けた・書けなかった。書けない間は、閉じると送っていない版が失われる。 */
  onWritable?(writable: boolean): void;
  /** 保存先 (差し替えはテスト用)。 */
  storage?: RunStorage;
  createLock?(): DraftLock;
  heldKeys?(): Promise<ReadonlySet<string>>;
}

export class RunJournal {
  readonly #storage: RunStorage;
  readonly #createLock: () => DraftLock;
  readonly #heldKeys: () => Promise<ReadonlySet<string>>;
  readonly #onWritable: (writable: boolean) => void;
  #lane: LaneWriter;
  #target: Pick<Window, "addEventListener"> | null = null;

  constructor(options: RunJournalOptions = {}) {
    this.#storage = options.storage ?? openRunStorage();
    this.#createLock = options.createLock ?? (() => new DraftLock());
    this.#heldKeys = options.heldKeys ?? (() => heldDraftKeys());
    this.#onWritable = options.onWritable ?? (() => undefined);
    this.#lane = this.#newLane();
  }

  /**
   * その作品の、どのタブも使っていない列を 1 つ引き継ぐ (新しいものから)。無ければ null。
   * 以後の `record` はその列に書く。**投げない** — 読めなければ無いものとして開く。
   */
  async claim(sketchId: string): Promise<RunLane | null> {
    try {
      const held = await this.#heldKeys();
      const left = (await this.#storage.lanes())
        .filter((lane) => lane.sketchId === sketchId)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      for (const { id } of left) {
        if (held.has(lockKey(id))) continue;
        const lock = this.#createLock();
        if (!(await lock.hold(lockKey(id), "exclusive"))) continue;
        // 握った後に読む。一覧を読んでから握るまでに、前の持ち主が送り終えていることがある。
        const found = await this.#storage.read(id);
        if (found === null || found.runs.length === 0) {
          await this.#storage.remove([id]);
          lock.release();
          continue;
        }
        this.#lane = this.#adopt(
          new LaneWriter(
            id,
            this.#storage,
            lock,
            this.#onWritable,
            new Map(found.runs.map((run) => [run.id, run.seq]))
          )
        );
        return laneOf(found.lane, found.runs);
      }
    } catch {
      // 読めない環境。列は無いものとして開く。
    }
    return null;
  }

  /** 列の今の姿を書き写す。空になったら null を渡す。 */
  record(lane: RunLane | null): void {
    this.#lane.write(lane);
  }

  /**
   * 今の列を端末に残したまま手を放す (別の作品へ移る・送れない作品だった)。次に同じ作品を
   * 開いたときに引き継がれる。
   */
  leave(): void {
    const left = this.#lane;
    this.#lane = this.#newLane();
    void left.settled().then(() => left.lock.release());
  }

  /** その作品の列を、ほかのタブの分も含めて消す (作品を削除した)。**投げない**。 */
  async discard(sketchId: string): Promise<void> {
    try {
      await this.#lane.settled();
      const lanes = await this.#storage.lanes();
      await this.#storage.remove(
        lanes.filter((lane) => lane.sketchId === sketchId).map(({ id }) => id)
      );
    } catch {
      // 消し残しは期限で消える。開いても、無い作品なので送られない。
    }
  }

  /** 期限を過ぎた、どのタブも使っていない列を消す。**投げない**。 */
  async cleanup(now = Date.now()): Promise<void> {
    try {
      const held = await this.#heldKeys();
      const expired = (await this.#storage.lanes()).filter(
        (lane) =>
          now - lane.updatedAt > LANE_LIFETIME_MS && !held.has(lockKey(lane.id))
      );
      if (expired.length > 0) {
        await this.#storage.remove(expired.map(({ id }) => id));
      }
    } catch {
      // 掃除できなくても編集は続けられる。
    }
  }

  /**
   * bfcache への出入りに合わせて列を放し・握り直す (`DraftLock`)。留守の間に別のタブが
   * 引き継いでいたら、手元の列を新しい列へ書き直す。両方が送っても ID が同じなので重ならない。
   */
  followPageLifecycle(target: Pick<Window, "addEventListener">): void {
    this.#target = target;
    this.#adopt(this.#lane);
  }

  #newLane(): LaneWriter {
    return this.#adopt(
      new LaneWriter(
        crypto.randomUUID(),
        this.#storage,
        this.#createLock(),
        this.#onWritable
      )
    );
  }

  #adopt(lane: LaneWriter): LaneWriter {
    if (this.#target !== null) {
      lane.lock.followPageLifecycle(this.#target, () => {
        if (this.#lane !== lane) return;
        this.#lane = this.#newLane();
        this.#lane.write(lane.wanted);
      });
    }
    return lane;
  }
}

function laneOf(
  { sketchId, gist, baseFiles, held }: LaneRecord,
  runs: readonly { id: string; files: SketchFiles; ranAt: number }[]
): RunLane {
  return {
    sketchId,
    gist,
    baseFiles,
    held,
    // 急ぐ理由は、保存を押したそのときのもの。引き継いだ版はふつうに送る。
    runs: runs.map(({ id, files, ranAt }) => ({
      id,
      files,
      ranAt,
      explicit: false,
    })),
  };
}
