/**
 * cast の出力窓の中で、主の窓の作品を映す受け側のエントリ (#1213 / ADR 0081 決定 4)。
 *
 * 作品は動かさない。主の窓の canvas を毎回の描画で取り込んで映し、状態だけを cast へ知らせる。
 * 暗転・終了は cast の画面が、この文書の外側の覆いと iframe の取り外しで行う (作品と同じ
 * プロセスにあるこの文書は、作品が止まらなくなると一緒に止まる)。
 */

import {
  envelope,
  type ReceiverMessage,
  type ReceiverState,
} from "@p5stage/shared";

import { readParentOrigin } from "../parent-origin";
import { CanvasSource, type WindowTree } from "./canvas-source";
import { Compositor } from "./compositor";
import { renderFrame, wholeOutput } from "./frame";

function main(): void {
  const parentOrigin = readParentOrigin();
  let reported: ReceiverState | null = null;
  const report = (state: ReceiverState): void => {
    if (state === reported) return;
    reported = state;
    window.parent.postMessage(
      envelope<ReceiverMessage>({ type: "receiver-state", state }),
      parentOrigin
    );
  };

  // `parent` は出力窓 (cast のオリジン)。別オリジンからも読める属性だけを使う。
  const opener = window.parent.opener as WindowTree | null;
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
  if (opener === null || gl === null) {
    report("failed");
    return;
  }

  let compositor = new Compositor(gl);
  const source = new CanvasSource(opener);

  // 描画の間に GPU がリセットされても、作り直せば続けられる。
  canvas.addEventListener("webglcontextlost", (event) =>
    event.preventDefault()
  );
  canvas.addEventListener("webglcontextrestored", () => {
    compositor = new Compositor(gl);
  });

  const fitToWindow = (): void => {
    const width = Math.round(window.innerWidth * window.devicePixelRatio);
    const height = Math.round(window.innerHeight * window.devicePixelRatio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  };

  const tick = (): void => {
    requestAnimationFrame(tick);
    if (gl.isContextLost()) return;
    fitToWindow();
    report(
      renderFrame(source, compositor, (content) => wholeOutput(content, canvas))
    );
  };
  tick();
}

main();
