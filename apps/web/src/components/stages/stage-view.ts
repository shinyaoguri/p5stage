/** ステージのページの、回せる模型 (#1629 / ADR 1629)。動く映像を映していなければ、動きがあるときだけ描く。 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { StageScene, Vec3 } from "../../lib/stages/model";
import type { Venue } from "../../lib/stages/venue-view";
import { buildStageModel } from "./stage-model";

export type StageAngle = "all" | "audience" | "top";

/** 開いたときに、回せることを見せる動き。 */
const INTRO = { angle: 0.55, ms: 1100 };
/** キー 1 回で回す角度と、拡大の割合。 */
const KEY = { turn: Math.PI / 24, zoom: 1.12 };

const vec = (v: Vec3) => new THREE.Vector3(...v);

/** WebGL を使えなければ投げる。`onAngle` は、決まった視点から離れたら null で呼ぶ。 */
export function mountStageView(
  canvas: HTMLCanvasElement,
  venue: Venue,
  { seat, solids }: Pick<StageScene, "seat" | "solids">,
  onAngle: (angle: StageAngle | null) => void
): { look: (angle: StageAngle) => void; play: (sample: string) => void } {
  const { mesh } = venue;

  // 止まっている模型を触らずに通り過ぎるスクロールは、ページに渡す。OrbitControls より先に聞く。
  canvas.addEventListener("wheel", (event) => {
    if (!event.ctrlKey && document.activeElement !== canvas)
      event.stopImmediatePropagation();
  });
  const { ball, whole, fit, draw, play } = buildStageModel(
    canvas,
    venue,
    solids,
    () => camera,
    true,
    turnIntro
  );

  /* ---------- 視点 ---------- */
  const camera = new THREE.PerspectiveCamera(36, 1, whole / 500, whole * 40);
  const orbit = new OrbitControls(camera, canvas);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.12;
  orbit.minDistance = whole / 50;
  orbit.maxDistance = whole * 8;
  let angle: StageAngle | null = "all";

  /** 向きを決め、模型の全部の点が収まる所まで離れる。 */
  function place(name: StageAngle): void {
    const back = new THREE.Vector3(4, 3, 9);
    if (name === "top") back.set(0, 1, 0.0001);
    if (name === "audience") {
      const { x, z } = vec(seat).sub(ball.center);
      const flat = Math.hypot(x, z);
      if (flat < whole / 100) back.set(0, 0.25, 1);
      else back.set(x / flat, 0.25, z / flat);
    }
    back.normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tall = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.92;
    const wide = tall * camera.aspect;
    const p = new THREE.Vector3();
    let far = whole / 20;
    for (let i = 0; i < mesh.points.length; i += 3) {
      p.fromArray(mesh.points, i).sub(ball.center);
      const aside = Math.abs(p.dot(right)) / wide;
      const above = Math.abs(p.dot(up)) / tall;
      far = Math.max(far, p.dot(back) + Math.max(aside, above));
    }
    // 引いた直後の慣性を残さずに、置き直す。
    orbit.enableDamping = false;
    orbit.update();
    orbit.target.copy(ball.center);
    camera.position.copy(ball.center).addScaledVector(back, far);
    orbit.update();
    orbit.enableDamping = true;
  }

  /** 縦の軸のまわりに `turn`、上下に `tilt` だけ回す。 */
  function rotate(turn: number, tilt = 0): void {
    const from = new THREE.Spherical().setFromVector3(
      camera.position.clone().sub(orbit.target)
    );
    from.theta += turn;
    from.phi = Math.min(Math.PI - 0.01, Math.max(0.01, from.phi + tilt));
    camera.position
      .copy(orbit.target)
      .add(new THREE.Vector3().setFromSpherical(from));
    orbit.update();
    draw();
  }

  let intro: { left: number; last: number | null } | null = null;
  function turnIntro(now: number): void {
    if (intro !== null) {
      const was = (intro.left / INTRO.ms) ** 3;
      intro.left = Math.max(0, intro.left - (now - (intro.last ?? now)));
      intro.last = now;
      const left = (intro.left / INTRO.ms) ** 3;
      if (intro.left === 0) intro = null;
      rotate((was - left) * INTRO.angle);
    }
    orbit.update();
  }
  orbit.addEventListener("change", draw);
  /** 手で動かし始めた。 */
  function free(): void {
    intro = null;
    if (angle === null) return;
    angle = null;
    onAngle(null);
  }
  orbit.addEventListener("start", free);

  canvas.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const act = {
      ArrowLeft: () => rotate(-KEY.turn),
      ArrowRight: () => rotate(KEY.turn),
      ArrowUp: () => rotate(0, -KEY.turn),
      ArrowDown: () => rotate(0, KEY.turn),
      "+": () => zoom(1 / KEY.zoom),
      "=": () => zoom(1 / KEY.zoom),
      "-": () => zoom(KEY.zoom),
    }[event.key];
    if (act === undefined) return;
    event.preventDefault();
    free();
    act();
  });
  function zoom(by: number): void {
    camera.position.sub(orbit.target).multiplyScalar(by).add(orbit.target);
    orbit.update();
    draw();
  }

  function resize(): void {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!fit(width, height)) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    intro = null;
    if (angle !== null) place(angle);
    draw();
  }
  resize();
  new ResizeObserver(resize).observe(canvas);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    rotate(-INTRO.angle);
    intro = { left: INTRO.ms, last: null };
  }
  draw();

  return {
    play,
    look(name) {
      intro = null;
      angle = name;
      place(name);
      onAngle(name);
      draw();
    },
  };
}
