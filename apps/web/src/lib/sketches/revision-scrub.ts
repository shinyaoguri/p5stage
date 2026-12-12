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
 * **既に並んでいる版は足さない** — 開いた直後に自分が出している版が流れてくる。
 */
export function appendHead(
  timeline: readonly ScrubEntry[],
  entry: ScrubEntry,
  limit: number = timeline.length > REVISION_LIST_LIMIT
    ? timeline.length + 1
    : REVISION_LIST_LIMIT
): ScrubEntry[] {
  if (timeline.some((known) => known.revision === entry.revision)) {
    return [...timeline];
  }
  const next = [...timeline, entry];
  return next.slice(Math.max(0, next.length - limit));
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

/** 版の中身を取る。成功したときだけ resolve する。 */
export type RevisionFetcher = (revision: string) => Promise<SketchFiles>;

/**
 * 取った版をページの中で覚えておく。
 *
 * Worker の応答はエッジに載らず、限定公開はブラウザでも `no-store` なので、
 * **行き来のたびに取り直すとそのままリクエストが増える** (ADR 0062)。版の中身は
 * 不変なので、同じページを開いている間は 1 版 1 回で足りる。
 *
 * 取っている最中の版は同じ Promise を返す (止まった位置を二重に取らない)。
 * 失敗は覚えない — 次に同じ版へ来たときにもう一度取る。
 */
export class RevisionCache {
  readonly #fetcher: RevisionFetcher;
  readonly #entries = new Map<string, Promise<SketchFiles>>();

  constructor(fetcher: RevisionFetcher) {
    this.#fetcher = fetcher;
  }

  /** 既に手元にある版 (SSR が出した中身など) を覚える。 */
  seed(revision: string, files: SketchFiles): void {
    this.#entries.set(revision, Promise.resolve(files));
  }

  has(revision: string): boolean {
    return this.#entries.has(revision);
  }

  get(revision: string): Promise<SketchFiles> {
    const known = this.#entries.get(revision);
    if (known !== undefined) return known;

    const pending = this.#fetcher(revision);
    this.#entries.set(revision, pending);
    pending.catch(() => {
      // 後から別の取得で埋まっていれば消さない。
      if (this.#entries.get(revision) === pending) {
        this.#entries.delete(revision);
      }
    });
    return pending;
  }
}
