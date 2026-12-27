/** 会場の画面の「元に戻す」。形の写しを、操作の前ごとに 1 つ残す (#1480)。 */
const MOST = 200;

export class VenueHistory<T> {
  #past: T[] = [];
  #future: T[] = [];
  #last = "";

  /** 変える直前に呼ぶ。同じ `key` が続く間 (角を引く、数字を打つ) は、1 回にまとめる。 */
  remember(state: () => T, key = "") {
    if (key && key === this.#last) return;
    this.#past = [...this.#past, state()].slice(-MOST);
    this.#future = [];
    this.#last = key;
  }
  /** 次の操作は、同じ `key` でも別に数える。 */
  cut() {
    this.#last = "";
  }
  undo(now: T): T | undefined {
    this.cut();
    const back = this.#past.pop();
    if (back !== undefined) this.#future.push(now);
    return back;
  }
  redo(now: T): T | undefined {
    this.cut();
    const next = this.#future.pop();
    if (next !== undefined) this.#past.push(now);
    return next;
  }
  clear() {
    this.#past = [];
    this.#future = [];
    this.cut();
  }
  get canUndo() {
    return this.#past.length > 0;
  }
  get canRedo() {
    return this.#future.length > 0;
  }
  /** 残してある形の全部。窓の大きさが変わったとき、どれも同じ所を照らすように直す。 */
  get all(): readonly T[] {
    return [...this.#past, ...this.#future];
  }
}
