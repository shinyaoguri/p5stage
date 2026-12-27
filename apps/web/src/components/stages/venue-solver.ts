/** 位置を求める計算を頼む側 (#1491)。画面は、計算している間も止まらない。 */
import type { fitVenue, Fitted, Mark } from "../../lib/stages/venue-fit";
import SolverWorker from "./venue-solver.worker?worker";

type Input = Parameters<typeof fitVenue>;
export interface SolverRequest {
  id: number;
  pieces: Input[0];
  lamps: Input[1];
  marks: Input[2];
}
export type SolverReply =
  { id: number; fitted: Fitted } | { id: number; doubts: Mark[] };

export class VenueSolver {
  #worker: Worker | null = null;
  #id = 0;
  #busy = false;
  #waiting: (() => void)[] = [];

  constructor(
    private readonly events: {
      onFitted(fitted: Fitted): void;
      /** 取り違えていそうな角が分かった。無ければ空。 */
      onDoubts(doubts: Mark[]): void;
      onBusy(busy: boolean): void;
    }
  ) {}

  /** 前に頼んだものの答えは捨てる。 */
  solve(pieces: Input[0], lamps: Input[1], marks: Input[2]) {
    this.#worker ??= this.#start();
    this.#set(true);
    const request: SolverRequest = { id: ++this.#id, pieces, lamps, marks };
    this.#worker.postMessage(request);
  }
  /** 角や大きさが変わった。計算中の答えは、もう今の形のものではない。 */
  cancel() {
    this.#id++;
    this.#set(false);
  }
  /** 計算が終わって、答えを使い終えるまで待つ。 */
  idle(): Promise<void> {
    return this.#busy
      ? new Promise((done) => this.#waiting.push(done))
      : Promise.resolve();
  }

  #start() {
    const worker = new SolverWorker();
    worker.addEventListener("message", (e: MessageEvent<SolverReply>) => {
      const reply = e.data;
      if (reply.id !== this.#id) return;
      if ("doubts" in reply) return this.events.onDoubts(reply.doubts);
      this.events.onFitted(reply.fitted);
      this.#set(false);
    });
    // 計算が落ちても、待っている保存や移動を止めない。
    worker.addEventListener("error", () => this.cancel());
    return worker;
  }
  #set(busy: boolean) {
    if (busy !== this.#busy) this.events.onBusy(busy);
    this.#busy = busy;
    if (!busy) for (const done of this.#waiting.splice(0)) done();
  }
}
