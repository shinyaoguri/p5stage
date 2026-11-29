/**
 * 本体から届いたマウスの位置を、表示中のスケッチへイベントとして届ける (ADR 0027)。
 *
 * 編集画面では透過エディタが実行面を覆っていて、マウスはスケッチに届かない。
 * 本体は位置だけを送ってくるので、ここで `pointermove` / `mousemove` に組み立てて
 * スケッチの文書へ dispatch する。ランナーとスケッチは同一オリジンなので
 * (ADR 0007)、スケッチ側にブリッジのスクリプトを差し込む必要は無い。
 *
 * 移植元 canvastage は p5 のグローバル変数 (`mouseX` など) へ直接代入し、
 * `requestAnimationFrame` のフックで毎フレーム上書きしていた。これは p5 の
 * グローバルモードでしか効かず、上書きが本物の入力を打ち消す。**イベントとして
 * 届ける**と、p5 は本物の入力と同じ経路 (window のリスナ → `clientX` から座標を
 * 計算) で受けるので、instance mode でも p5 2.x でも素の JS でも同じように効き、
 * 本物の入力と競り合わない。
 *
 * 届けるのは移動だけ。押す・離す・キー入力はエディタの操作そのものなので渡さない。
 */

/** マウスを 1 つだけ持つ環境として名乗る。p5 2.x は pointerId ごとに状態を持つ。 */
const POINTER_ID = 1;

/** イベントを組み立てるのに使う、スケッチ側の realm のコンストラクタ。 */
interface SketchRealm {
  readonly MouseEvent: typeof MouseEvent;
  readonly PointerEvent?: typeof PointerEvent;
}

export class PointerRelay {
  /** 前回届けた文書と位置。`movementX/Y` (p5 の `movedX/Y`) を出すのに使う。 */
  #document: Document | null = null;
  #x = 0;
  #y = 0;

  /**
   * 位置 (ランナー文書の左上が原点) をスケッチの座標へ直して届ける。
   * 表示中のスケッチが無ければ何もしない。
   */
  move(frame: HTMLIFrameElement | null, x: number, y: number): void {
    const doc = frame?.contentDocument ?? null;
    const win = frame?.contentWindow ?? null;
    if (frame == null || doc === null || win === null) return;

    const rect = frame.getBoundingClientRect();
    const clientX = x - rect.left;
    const clientY = y - rect.top;

    // 実行が替わった直後の最初の 1 回は、前の文書の位置との差を出さない。
    const sameDocument = doc === this.#document;
    const movementX = sameDocument ? clientX - this.#x : 0;
    const movementY = sameDocument ? clientY - this.#y : 0;
    this.#document = doc;
    this.#x = clientX;
    this.#y = clientY;

    // 本物の入力と同じく、真下の要素から window まで泡立たせる。p5 は window で、
    // `createButton()` などの要素は自分自身で聞いている。
    const target =
      doc.elementFromPoint(clientX, clientY) ?? doc.documentElement;
    // スケッチ側の realm で作る。`event instanceof MouseEvent` を見るコードがある。
    const realm = win as unknown as SketchRealm;

    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX,
      clientY,
      screenX: clientX,
      screenY: clientY,
      movementX,
      movementY,
      buttons: 0,
    };

    // 本物のブラウザと同じ順 (pointer → mouse) で送る。p5 2.x は pointermove を、
    // 1.x は mousemove を聞いている。
    if (realm.PointerEvent !== undefined) {
      target.dispatchEvent(
        new realm.PointerEvent("pointermove", {
          ...base,
          // 移動中に押されたボタンは無い (pointermove の慣例で -1)。
          button: -1,
          pointerId: POINTER_ID,
          pointerType: "mouse",
          isPrimary: true,
        })
      );
    }
    target.dispatchEvent(
      new realm.MouseEvent("mousemove", { ...base, button: 0 })
    );
  }
}
