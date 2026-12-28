/**
 * コレクションの作品を順に映す (#1437 / ADR 1437)。どれを映すかと、いつ替えるかだけを受け持ち、
 * DOM には触れない。
 *
 * - 映せない作品は飛ばす。1 つも映せなければ、今の映像を続ける
 * - 通信できない間は動かず、次の番にやり直す (#835)
 * - 手で替えたら、その作品から数え直す (ADR 0137 決定 2)
 */

import type { CastProgram } from "../../lib/cast/collection";
import {
  RotationTimer,
  type RotationState,
} from "../../lib/studios/collection-rotation";
import type { RefusalKind } from "./cast-api";
import type { StartResult } from "./performance";

type PlaylistWork = Pick<CastProgram, "id" | "seconds" | "performable">;

export class Playlist {
  readonly works: readonly PlaylistWork[];
  readonly #start: (id: string) => Promise<StartResult>;
  readonly #isShowing: () => boolean;
  readonly #onChange: () => void;
  readonly #timer: RotationTimer;
  /** 最後に映した作品の位置。まだなら -1。 */
  #index = -1;
  /** まだ何も映していないときに、映し始める位置。 */
  #first = 0;
  /** 映そうとしている作品の位置。 */
  #target: number | null = null;
  /** 替える操作の番号。後の操作が来たら、前の操作の続きは捨てる。 */
  #turn = 0;

  constructor(
    works: readonly PlaylistWork[],
    start: (id: string) => Promise<StartResult>,
    /** いま、この並びの作品を映しているか。 */
    isShowing: () => boolean,
    onChange: () => void
  ) {
    this.works = works;
    this.#start = start;
    this.#isShowing = isShowing;
    this.#onChange = onChange;
    this.#timer = new RotationTimer({
      intervalMs: 0,
      // 作品の用意が長さより長くかかっても、途中で次へ替えない。
      advance: () => {
        if (this.#target === null) void this.step(1);
      },
      onState: onChange,
    });
  }

  get state(): RotationState {
    return this.#timer.state;
  }

  get index(): number {
    return this.#index;
  }

  get playable(): boolean {
    return this.works.some(({ performable }) => performable);
  }

  /** まだ何も映していないときに、この作品から映し始める (#1563)。 */
  cue(id: string): void {
    this.#first = Math.max(
      this.works.findIndex((work) => work.id === id),
      0
    );
  }

  /** 自動で替え始める。映していなければ、前に映していた作品か、映し始める作品から。 */
  play(): void {
    if (!this.playable) return;
    const at = this.#index < 0 ? this.#first : this.#index;
    this.#timer.setIntervalMs(this.#lengthOf(at));
    this.#timer.start();
    if (!this.#isShowing()) void this.#go(at, 1);
  }

  /** 自動で替えるのをやめる。映像はそのまま。 */
  pause(): void {
    this.#timer.pause();
  }

  /** 前 (-1) か次 (1) の作品へ。端まで行ったら、反対の端へ戻る。 */
  async step(by: 1 | -1): Promise<void> {
    const { length } = this.works;
    // ほかに映せるものが無いとき、映している作品を始め直さない。
    const tries = this.#isShowing() ? length - 1 : length;
    await this.#go((this.#target ?? this.#index) + by, by, tries);
  }

  /** 選んだ作品を映す。映せなくても、代わりは映さない。 */
  async jump(id: string): Promise<void> {
    const at = this.works.findIndex((work) => work.id === id);
    if (at >= 0) await this.#go(at, 1, 1);
  }

  /** 別の作品を映すか、上演を終える。替えている途中なら、その続きも捨てる。 */
  stop(): void {
    this.#turn += 1;
    this.#target = null;
    this.#timer.stop();
  }

  #lengthOf(index: number): number {
    return (this.works[index]?.seconds ?? 0) * 1000;
  }

  async #go(
    from: number,
    by: 1 | -1,
    tries = this.works.length
  ): Promise<void> {
    const turn = ++this.#turn;
    const { length } = this.works;
    for (let tried = 0; tried < tries; tried += 1) {
      const at = (((from + by * tried) % length) + length) % length;
      const work = this.works[at]!;
      if (!work.performable) continue;
      this.#target = at;
      const result = await this.#start(work.id);
      if (turn !== this.#turn) return;
      if (result === "shown") {
        this.#index = at;
        this.#target = null;
        this.#timer.setIntervalMs(this.#lengthOf(at));
        this.#onChange();
        return;
      }
      if (!SKIPPED.has(result)) break;
    }
    this.#target = null;
    this.#timer.restart();
    this.#onChange();
  }
}

/** 次の作品なら映せるかもしれない断られ方。 */
const SKIPPED: ReadonlySet<StartResult> = new Set<RefusalKind>([
  "work",
  "mapping",
]);
