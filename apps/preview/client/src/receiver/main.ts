/**
 * cast の出力窓の中で、主の窓の作品を映す受け側のエントリ (#1213 / ADR 0081 決定 4)。
 *
 * 作品は動かさない。主の窓の canvas を毎回の描画で取り込み、cast から届いた並び (四隅とマスク) に
 * 映して、状態だけを cast へ知らせる。
 * 暗転・終了は cast の画面が、この文書の外側の覆いと iframe の取り外しで行う (作品と同じ
 * プロセスにあるこの文書は、作品が止まらなくなると一緒に止まる)。
 */

import {
  envelope,
  readReceiverPlace,
  type ReceiverMessage,
  type ReceiverState,
  type Size,
} from "@p5stage/shared";

import { readParentOrigin } from "../parent-origin";
import { CanvasSource, type WindowTree } from "./canvas-source";
import { CONTEXT_OPTIONS, Compositor } from "./compositor";
import { FrameMeter } from "./frame-meter";
import { NOTHING, mappedPicture, renderFrame, wholePicture } from "./frame";
import { LayoutInbox } from "./layout-inbox";
import { PatternSource } from "./test-pattern";

/** 操作画面の中の絵の、長いほうの画素の上限。 */
const MAX_CONSOLE_EDGE = 3840;

function main(): void {
  const parentOrigin = readParentOrigin();
  const send = (message: ReceiverMessage): void =>
    window.parent.postMessage(envelope(message), parentOrigin);
  let reported: ReceiverState | null = null;
  const report = (state: ReceiverState): void => {
    if (state === reported) return;
    reported = state;
    send({ type: "receiver-state", state });
  };

  // 主の窓を持ち、並びを送ってくる cast の操作画面。出力窓の中では、出力窓を開いた窓。
  // 別オリジンからも読める属性だけを使う。
  const place = readReceiverPlace(window.location.search);
  const castConsole = (
    place === "console" ? window.parent : window.parent.opener
  ) as WindowTree | null;
  const inbox = new LayoutInbox(parentOrigin, castConsole);
  window.addEventListener("message", (event) => inbox.receive(event));

  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const gl = canvas.getContext("webgl2", CONTEXT_OPTIONS);
  if (castConsole === null || gl === null) {
    report("failed");
    return;
  }

  let compositor = new Compositor(gl);
  const work = new CanvasSource(castConsole);
  const patterns = new PatternSource();
  const source = {
    current: () => {
      const { pattern, canvas: size } = inbox.latest ?? {};
      return pattern && size ? patterns.current(pattern, size) : work.current();
    },
  };

  // 描画の間に GPU がリセットされても、作り直せば続けられる。
  canvas.addEventListener("webglcontextlost", (event) =>
    event.preventDefault()
  );
  canvas.addEventListener("webglcontextrestored", () => {
    compositor = new Compositor(gl);
  });

  const fitToWindow = (): void => {
    // 操作画面で拡大した絵 (#1455) は枠が何倍にもなるので、出力の画素より細かくは描かない。
    const most =
      place === "console"
        ? MAX_CONSOLE_EDGE / Math.max(window.innerWidth, window.innerHeight, 1)
        : Infinity;
    const density = Math.min(window.devicePixelRatio, most);
    const width = Math.round(window.innerWidth * density);
    const height = Math.round(window.innerHeight * density);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  };

  const meter = new FrameMeter();
  const tick = (now: number): void => {
    requestAnimationFrame(tick);
    if (gl.isContextLost()) return;
    fitToWindow();
    let shown: Size | null = null;
    report(
      renderFrame(source, compositor, (content) => {
        shown = content;
        if (place === null) return wholePicture(content, canvas);
        // 並びが届くまでは黒。合わせる前の絵を会場に出さない。
        return inbox.latest === null
          ? NOTHING
          : mappedPicture(inbox.latest, content, canvas, inbox.venue);
      })
    );
    const fps = meter.tick(now);
    if (fps !== null) {
      send({ type: "receiver-metrics", metrics: { fps, content: shown } });
    }
  };
  requestAnimationFrame(tick);
}

main();
