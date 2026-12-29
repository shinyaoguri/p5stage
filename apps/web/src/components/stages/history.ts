/** 元に戻す・やり直すための、形の並び (#1503)。中身の比べ方だけを知り、形の作り直しは知らない。 */

/** 戻れる回数。Cast のマッピングと同じ。 */
const MAX_STEPS = 100;

export class History<T> {
  #past: T[] = [];
  #future: T[] = [];
  #now: T;

  constructor(first: T) {
    this.#now = first;
  }

  get canUndo(): boolean {
    return this.#past.length > 0;
  }

  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  /** いまの形を覚える。前と同じなら何もせず false。 */
  note(next: T): boolean {
    if (JSON.stringify(next) === JSON.stringify(this.#now)) return false;
    this.#past = [...this.#past.slice(1 - MAX_STEPS), this.#now];
    this.#future = [];
    this.#now = next;
    return true;
  }

  /** 1 つ前の形にする。無ければ null。 */
  undo(): T | null {
    return this.#step(this.#past, this.#future);
  }

  redo(): T | null {
    return this.#step(this.#future, this.#past);
  }

  #step(from: T[], to: T[]): T | null {
    const next = from.pop();
    if (next === undefined) return null;
    to.push(this.#now);
    this.#now = next;
    return next;
  }
}
