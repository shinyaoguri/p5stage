/**
 * 作品ページの版のシークバー (#399 / ADR 0062) の判断。
 *
 * DOM にも fetch にも触らない純ロジック。シークバー (`scripts/sketch/revision-scrubber.ts`)
 * と差し替え (`scripts/sketch/sketch-view.ts`) が、**どの版を・どの URL で・何回取るか**を
 * ここに寄せて読めるようにしてある。
 */

import type { SketchFiles } from "@p5stage/shared";

import { REVISION_LIST_LIMIT } from "./revision-view";

/** シークバーの目盛り 1 つ = p5stage がコピーを持っている版 1 つ。 */
export interface ScrubEntry {
  readonly revision: string;
  /**
   * p5stage がコピーを持った時刻 (エポックミリ秒 — ADR 0016)。Gist から並べた版
   * (`source: "gist"`) はコミット時刻。
   */
  readonly createdAt: number;
  /**
   * 中身の出どころ。無ければ p5stage のコピー。台帳の窓より古い版は作者の Gist から並べる
   * (#702 / ADR 0109 決定 6)。過去の版の帯の言い方 (「のコピー」「の版」) を分ける。
   */
  readonly source?: "copy" | "gist";
  /** 編集の回の終わりの版。次の版との間に境目の印を付ける (ADR 0156 決定 7)。 */
  readonly sessionEnd?: boolean;
  /** 作者のメモ (#1566)。 */
  readonly note?: string;
}

/**
 * 履歴 (新しい順) を、シークバーの並び (古い → 新しい) にする。
 *
 * **最新の版が右端に来ないときは null** (シークバーを出さず、今の履歴リンクのままにする)。
 * 台帳の並びは「コピーを持った時刻」なので、埋め直しの都合で今の版より後にコピーした旧版が
 * 並ぶことがある。右端が最新でないシークバーは「右へ動かすほど新しい」の約束が崩れ、
 * 最新へ戻る位置も分からなくなる。1 つしか無ければ動かす先が無い。
 */
export function scrubTimeline(
  newestFirst: readonly ScrubEntry[],
  head: string | null
): ScrubEntry[] | null {
  if (head === null) return null;

  const seen = new Set<string>();
  const timeline: ScrubEntry[] = [];
  for (const entry of [...newestFirst].reverse()) {
    if (seen.has(entry.revision)) continue;
    seen.add(entry.revision);
    timeline.push(entry);
  }

  if (timeline.length < 2) return null;
  if (timeline[timeline.length - 1]?.revision !== head) return null;
  return timeline;
}

/**
 * 作者が保存して版が進んだ (Phase 4-2 の知らせ)。右端に足す。
 *
 * 並べる件数は SSR と同じ上限に揃え、溢れた古い方から落とす (開いたままのページで
 * 際限なく伸びない)。ただし**閲覧者が左へ伸ばした後 (#702 — 上限より多く並んでいる) は
 * 落とさない** — たどっている途中の版が保存の知らせで押し出されると、つまみの下から消える。
 * **見ている版 (`viewing`) も落とさない** — 落とすと、つまみだけが最新へ飛ぶ (#915)。
 * **既に並んでいる版は足さない** — 開いた直後に自分が出している版が流れてくる。
 */
export function appendHead(
  timeline: readonly ScrubEntry[],
  entry: ScrubEntry,
  viewing: string | null = null,
  limit: number = timeline.length > REVISION_LIST_LIMIT
    ? timeline.length + 1
    : REVISION_LIST_LIMIT
): ScrubEntry[] {
  if (timeline.some((known) => known.revision === entry.revision)) {
    return [...timeline];
  }
  const next = [...timeline, entry];
  const overflow = Math.max(0, next.length - limit);
  const kept = next.findIndex((known) => known.revision === viewing);
  return next.slice(kept === -1 ? overflow : Math.min(overflow, kept));
}

/**
 * 左端の先から取れた古い版 (新しい順 — 一覧 API の並び) を左に足す (#702 / ADR 0109 決定 6)。
 *
 * 並び (古い → 新しい) と右端 (最新) は変えない。**既に並んでいる版は足さない** — 一覧は
 * 台帳の窓と Gist をつないで返すので、取り直しや保存の知らせと重なることがある。
 */
export function prependOlder(
  timeline: readonly ScrubEntry[],
  olderNewestFirst: readonly ScrubEntry[]
): ScrubEntry[] {
  const seen = new Set(timeline.map((entry) => entry.revision));
  const older: ScrubEntry[] = [];
  for (const entry of [...olderNewestFirst].reverse()) {
    if (seen.has(entry.revision)) continue;
    seen.add(entry.revision);
    older.push(entry);
  }
  return [...older, ...timeline];
}

/** URL で版を指すクエリのキー (`sketchRevisionPath` と同じ)。 */
const REVISION_PARAM = "rev";

/**
 * その版を見ているときの URL。
 *
 * **最新ならクエリの無い正規 URL** (同じ中身に 2 つの URL を持たせない — ADR 0016)。
 * 版以外のクエリ (表示モードの `?view=` — #321) は残す。
 */
export function scrubUrl(
  currentHref: string,
  revision: string,
  head: string
): string {
  const url = new URL(currentHref);
  if (revision === head) url.searchParams.delete(REVISION_PARAM);
  else url.searchParams.set(REVISION_PARAM, revision);
  return url.href;
}

/** URL が指している版。無ければ最新を見ている。 */
export function revisionFromSearch(search: string): string | null {
  return new URLSearchParams(search).get(REVISION_PARAM);
}

/** 目盛りの位置 (0 = 左端, 1 = 右端)。等間隔に置く (保存は短い時間に固まるため)。 */
export function scrubPosition(index: number, count: number): number {
  if (count < 2) return 1;
  return Math.min(1, Math.max(0, index / (count - 1)));
}

/**
 * `from` から見て、すぐ前 (`-1`) か後 (`1`) の節目の位置。並んでいる中に無ければ null (#915 / ADR 0915)。
 *
 * 節目は、編集の回の終わり・提出した版 (`submitted`)・最新 (右端) の 3 つ。
 */
export function neighborMilestone(
  timeline: readonly ScrubEntry[],
  submitted: { has(revision: string): boolean },
  from: number,
  direction: -1 | 1
): number | null {
  for (
    let i = from + direction;
    i >= 0 && i < timeline.length;
    i += direction
  ) {
    const entry = timeline[i];
    if (entry === undefined) return null;
    if (
      i === timeline.length - 1 ||
      entry.sessionEnd === true ||
      submitted.has(entry.revision)
    ) {
      return i;
    }
  }
  return null;
}

/** 描く目盛りの上限。これより詰まると、線がつながって帯に見える。 */
const MAX_TICKS = 60;

/** 描く目盛り 1 本。 */
export interface ScrubTick {
  /** 0 = 左端, 1 = 右端。 */
  readonly position: number;
  /** 編集の回の境目 (ADR 1511)。 */
  readonly sessionEnd: boolean;
}

/**
 * 描く目盛り。並びが長くなったら間引き、両端は必ず残す (#914)。
 * 間引くのは見た目だけで、つまみはどの版にも止まる。
 *
 * `sessionEnds` は編集の回の境目になる位置 (添字)。間引かずに、その版の位置へ描く。
 */
export function scrubTicks(
  count: number,
  sessionEnds: readonly number[] = []
): ScrubTick[] {
  const ends = new Set(sessionEnds.map((index) => scrubPosition(index, count)));
  const shown = Math.min(count, MAX_TICKS);
  const plain = Array.from({ length: shown }, (_, index) =>
    scrubPosition(index, shown)
  ).filter((position) => !ends.has(position));
  return [
    ...plain.map((position) => ({ position, sessionEnd: false })),
    ...[...ends].map((position) => ({ position, sessionEnd: true })),
  ].sort((a, b) => a.position - b.position);
}

/** 版の中身を取る。成功したときだけ resolve する。 */
export type RevisionFetcher = (revision: string) => Promise<SketchFiles>;

/**
 * ページの中で覚えておく版の件数の上限 (#912 / ADR 0142)。
 *
 * 目盛りの 20 件 (`REVISION_LIST_LIMIT`) をすべて持てて、左へ 1 段伸ばした分 (#702) や
 * 開いた時点の版を足しても溢れにくい数。20 件では、目盛りの外の 1 件と行き来するだけで
 * 目盛りの端の版を手放す。
 */
export const REVISION_CACHE_MAX_ENTRIES = 32;

/**
 * ページの中で覚えておく版の中身の容量の上限 (バイト — #912 / ADR 0142)。
 *
 * 数えるのは `revisionBytes` の見積もり。ふつうの作品 (数 KB〜数十 KB) では件数の上限が先に
 * 効き、1 版が 50 万バイト (約 25 万字) を超える大きな作品でだけこちらが効く。目盛りの 20 件は
 * 1 版 約 80 万バイト (約 40 万字) まで丸ごと収まる。
 */
export const REVISION_CACHE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * 版の中身がメモリで占める大きさの見積もり (バイト)。
 *
 * JS の文字列は UTF-16 なので、ファイル名と中身の長さ (コード単位) の 2 倍で数える。
 * 英数字だけの文字列はエンジンが 1 バイトで持つことがあるので、上に寄せた見積もり。
 */
export function revisionBytes(files: SketchFiles): number {
  let units = 0;
  for (const [name, content] of Object.entries(files)) {
    units += name.length + content.length;
  }
  return units * 2;
}

export interface RevisionCacheOptions {
  /**
   * 今は手放せない版 (画面に出ている版・実行中の版)。整理のたびに聞く。
   *
   * 取っている最中の版はキャッシュが自分で守るので、ここに含めなくてよい。
   */
  pinned?(): Iterable<string | null>;
  /** 件数の上限。既定は `REVISION_CACHE_MAX_ENTRIES`。 */
  readonly maxEntries?: number;
  /** 容量の上限 (`revisionBytes` の合計)。既定は `REVISION_CACHE_MAX_BYTES`。 */
  readonly maxBytes?: number;
}

interface CachedRevision {
  readonly files: SketchFiles;
  readonly bytes: number;
}

/**
 * 取った版をページの中で覚えておく。
 *
 * Worker の応答はエッジに載らず、限定公開はブラウザでも `no-store` なので、
 * **行き来のたびに取り直すとそのままリクエストが増える** (ADR 0062)。版の中身は
 * 不変なので、直近に行き来している版は 1 版 1 回で足りる。
 *
 * 取っている最中の版は同じ Promise を返す (止まった位置を二重に取らない)。
 * 失敗は覚えない — 次に同じ版へ来たときにもう一度取る。
 *
 * **覚えておく量には上限がある** (#912 / ADR 0142)。長いライブを追い続けると版は
 * 何百も届くので、件数と容量のどちらかを超えたら、最近使っていない版から手放す。
 * 手放さないのは、画面に出ている版・実行中の版 (`pinned`)・取っている最中の版・
 * いま取れた (いま引かれた) 版。これらだけで上限を超えるとき (1 版が容量の上限より
 * 大きい作品) は、守られている間だけ上限を超えて持ち、外れた後の整理で手放す。
 * 手放すのはページの中の写しだけで、目盛りも保存された版もそのまま。
 */
export class RevisionCache {
  readonly #fetcher: RevisionFetcher;
  readonly #pinned: () => Iterable<string | null>;
  readonly #maxEntries: number;
  readonly #maxBytes: number;
  /** 手元にある版。Map の並び (挿入順) を「最近使った順」に使う。先頭がいちばん古い。 */
  readonly #entries = new Map<string, CachedRevision>();
  /** 取っている最中の版。整理の対象にしない。 */
  readonly #pending = new Map<string, Promise<SketchFiles>>();
  /**
   * 一度は手元にあったが、整理で手放した版。持つのは SHA だけ (1 件 数十バイト) なので、
   * 720 版を追っても中身の 1 版ぶんに満たない。
   */
  readonly #evicted = new Set<string>();
  #bytes = 0;

  constructor(fetcher: RevisionFetcher, options: RevisionCacheOptions = {}) {
    this.#fetcher = fetcher;
    this.#pinned = options.pinned ?? (() => []);
    this.#maxEntries = options.maxEntries ?? REVISION_CACHE_MAX_ENTRIES;
    this.#maxBytes = options.maxBytes ?? REVISION_CACHE_MAX_BYTES;
  }

  /** 既に手元にある版 (SSR が出した中身など) を覚える。 */
  seed(revision: string, files: SketchFiles): void {
    this.#store(revision, files);
  }

  /** 手元にあるか、取っている最中か。 */
  has(revision: string): boolean {
    return this.#entries.has(revision) || this.#pending.has(revision);
  }

  /** 手元にある版の数 (取っている最中の版は数えない)。 */
  get size(): number {
    return this.#entries.size;
  }

  /** 手元にある版の容量の合計 (`revisionBytes`)。 */
  get bytes(): number {
    return this.#bytes;
  }

  /**
   * 一度は手元にあったが整理で手放し、まだ取り直せていない版か。
   *
   * 取り直しに失敗したときの扱いを分けるのに使う。この版はこのページで一度出せているので、
   * 今取れないのは「無い」ではなく「今は見られない」(ライブが終わって編集中の版が伏せられた・
   * 公開範囲が変わった・GitHub から取れない)。
   */
  wasEvicted(revision: string): boolean {
    return this.#evicted.has(revision) && !this.#entries.has(revision);
  }

  get(revision: string): Promise<SketchFiles> {
    const known = this.#entries.get(revision);
    if (known !== undefined) {
      // 最近使った側 (末尾) へ移す。
      this.#entries.delete(revision);
      this.#entries.set(revision, known);
      this.#trim(revision);
      return Promise.resolve(known.files);
    }

    const inflight = this.#pending.get(revision);
    if (inflight !== undefined) return inflight;

    const pending = this.#fetcher(revision);
    this.#pending.set(revision, pending);
    pending.then(
      (files) => {
        this.#settle(revision, pending);
        this.#store(revision, files);
      },
      () => this.#settle(revision, pending)
    );
    return pending;
  }

  #settle(revision: string, pending: Promise<SketchFiles>): void {
    if (this.#pending.get(revision) === pending) this.#pending.delete(revision);
  }

  #store(revision: string, files: SketchFiles): void {
    const previous = this.#entries.get(revision);
    if (previous !== undefined) {
      this.#entries.delete(revision);
      this.#bytes -= previous.bytes;
    }
    const bytes = revisionBytes(files);
    this.#entries.set(revision, { files, bytes });
    this.#bytes += bytes;
    this.#evicted.delete(revision);
    this.#trim(revision);
  }

  /**
   * 上限に収まるまで、最近使っていない版から手放す。`keep` (いま取れた・引かれた版) と
   * 守られている版は飛ばす。
   */
  #trim(keep: string): void {
    if (!this.#over()) return;
    const pinned = new Set(this.#pinned());
    for (const [revision, entry] of this.#entries) {
      if (!this.#over()) return;
      if (revision === keep || pinned.has(revision)) continue;
      this.#entries.delete(revision);
      this.#bytes -= entry.bytes;
      this.#evicted.add(revision);
    }
  }

  #over(): boolean {
    return (
      this.#entries.size > this.#maxEntries || this.#bytes > this.#maxBytes
    );
  }
}
