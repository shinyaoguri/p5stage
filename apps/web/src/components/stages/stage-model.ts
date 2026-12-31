/**
 * テストパターンを映した、ステージの模型 (#1629・#1630 / ADR 1629)。ステージのページと、作品を選ぶ前の
 * Cast が、それぞれの視点から描く。面と出力の当たり方は Cast と同じ `Venue` から作る。
 */
import * as THREE from "three";
import { MAX_OUTPUTS, type StageScene } from "../../lib/stages/model";
import type { Venue } from "../../lib/stages/venue-view";
import { LIGHT_GLSL, LightMap } from "./light-map";
import { lensCameras, litSpots } from "./lit-spots";
import {
  ballOf,
  cellOf,
  PATTERN_GLSL,
  numberLabel,
  numberMaterial,
  numberTexture,
  outputColor,
  screenSlots,
  screensOn,
  wholeOf,
} from "./output-pattern";
import { outputTone } from "./output-tone";
import { sampleIndex, STAGE_SAMPLES } from "../../lib/stages/samples";

const VERTEX = /* glsl */ `
  attribute vec2 place;
  varying vec2 vPlace;
  varying vec3 vWorld;
  varying vec3 vNormal;
  void main() {
    vPlace = place;
    vWorld = position;
    vNormal = normal;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }`;

/** 映像を見せる間 (`uSample` が 0 でない) は、会場の明かりを落とす。 */
const FRAGMENT = /* glsl */ `
  uniform vec3 uPlain;
  varying vec2 vPlace;
  varying vec3 vWorld;
  varying vec3 vNormal;
  ${LIGHT_GLSL}
  ${PATTERN_GLSL}

  void main() {
    vec3 n = normalize(vNormal);
    float shade = 0.6 + 0.4 * max(dot(n, normalize(vec3(0.35, 0.85, 0.45))), 0.0);
    vec3 color = uPlain * shade * (uSample == 0 ? 1.0 : 0.22);
    if (gl_FrontFacing) {
      int found[${MAX_OUTPUTS}];
      int count = 0;
      for (int i = 0; i < uCount; i++) {
        bool on = uScreened ? screenAt(i, vPlace) : lightAt(i, vWorld, n);
        if (on) found[count++] = i;
      }
      if (count > 0) color = pattern(vPlace, vWorld, color, shade, found, count);
    } else {
      color *= 0.6;
    }
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }`;

const vec = (v: readonly [number, number, number]) => new THREE.Vector3(...v);

export interface StageModel {
  /** 模型を囲む球と、その差し渡し。 */
  ball: THREE.Sphere;
  whole: number;
  /** 大きさを合わせる。変わっていなければ false。 */
  fit: (width: number, height: number) => boolean;
  /** 次のコマで 1 度だけ描く。 */
  draw: () => void;
  /** 映すサンプルの映像を替える。動くものは、見えている間だけ描き続ける。 */
  play: (sample: string) => void;
  dispose: () => void;
}

/** WebGL を使えなければ投げる。`before` は、描く直前に毎回呼ぶ。 */
export function buildStageModel(
  canvas: HTMLCanvasElement,
  venue: Venue,
  solids: StageScene["solids"],
  camera: () => THREE.Camera,
  /** プロジェクタの位置と光の線も出すか。 */
  devices: boolean,
  before: (now: number) => void = () => {}
): StageModel {
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const [ink, paper] = [token("--ink"), token("--paper")];
  const { mesh, surfaces, outputs } = venue;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(ink);

  /** 光を遮る面だけを入れる。線・番号・機器は `over` に入れ、影を描くときは外す。 */
  const scene = new THREE.Scene();
  const over = new THREE.Group();
  const ball = ballOf(venue);
  const whole = wholeOf(ball);

  /* ---------- 面 ---------- */
  const cameras = lensCameras(venue);
  const light = new LightMap(cameras);
  const shared = {
    ...light.uniforms,
    uPlain: { value: new THREE.Color(paper).multiplyScalar(0.16) },
    uCount: { value: outputs.length },
    uSample: { value: 0 },
    uTime: { value: 0 },
    uMiddle: { value: ball.center },
    uWhole: { value: whole },
    uTone: {
      value: Array.from({ length: MAX_OUTPUTS }, (_, i) => outputColor(i)),
    },
  };
  const outline = new THREE.LineBasicMaterial({
    color: paper,
    transparent: true,
    opacity: 0.35,
  });
  // 部屋の壁は、外から中を見通せるよう裏を描かない。板は、裏へ回っても板に見えるようにする。
  const rooms = new Set(solids.flatMap((s) => (s.room ? [s.code] : [])));
  const faces: THREE.Mesh[] = [];
  for (const [code, face] of surfaces) {
    const { start, count, oneSided } = mesh.parts[face.part]!;
    const points = mesh.points.slice(start * 3, (start + count) * 3);
    const place = new Float32Array(count * 2);
    const [center, right, down] = [
      vec(face.center),
      vec(face.right),
      vec(face.down),
    ];
    const p = new THREE.Vector3();
    for (let i = 0; i < count; i += 1) {
      p.fromArray(points, i * 3).sub(center);
      place.set([p.dot(right), p.dot(down)], i * 2);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
    geometry.setAttribute("place", new THREE.BufferAttribute(place, 2));
    geometry.computeVertexNormals();
    const screens = screensOn(venue, code, face);
    const one = new THREE.Mesh(
      geometry,
      new THREE.ShaderMaterial({
        uniforms: {
          ...shared,
          uCell: { value: cellOf(face, whole) },
          uScreened: { value: screens.some(Boolean) },
          uScreen: { value: screenSlots(screens) },
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        side:
          oneSided || rooms.has(face.solid.code)
            ? THREE.FrontSide
            : THREE.DoubleSide,
        shadowSide: oneSided ? THREE.FrontSide : THREE.DoubleSide,
        // 線と番号を、面の手前に出す。
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      })
    );
    faces.push(one);
    scene.add(one);
    over.add(
      new THREE.LineSegments(new THREE.EdgesGeometry(geometry), outline)
    );
  }

  /* ---------- 番号 ---------- */
  const labels = new THREE.Group();
  over.add(labels);
  const numbers = outputs.map((_, i) => numberMaterial(i, paper, ink));
  for (const spot of litSpots(venue, cameras, whole / 45))
    labels.add(
      numberLabel(spot, surfaces.get(spot.surface)!, numbers[spot.output]!)
    );

  /* ---------- プロジェクタ ---------- */
  const ray = new THREE.Raycaster();
  for (const [i, lens] of devices ? cameras : []) {
    const from = lens.position;
    const forward = lens.getWorldDirection(new THREE.Vector3());
    ray.set(from, forward);
    const far = ray.intersectObjects(faces, false)[0]?.distance ?? whole / 4;
    const ends = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].flatMap(([x, y]) => {
      const to = new THREE.Vector3(x, y, -1).unproject(lens).sub(from);
      ray.set(from, to.normalize());
      const hit = ray.intersectObjects(faces, false)[0];
      return [
        from,
        hit?.point ??
          from
            .clone()
            .addScaledVector(to, far / Math.max(0.1, to.dot(forward))),
      ];
    });
    const mark = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: numberTexture(i, outputTone(i), ink),
        sizeAttenuation: false,
        depthTest: false,
      })
    );
    mark.scale.setScalar(0.042);
    mark.position.copy(from);
    mark.renderOrder = 1;
    over.add(
      mark,
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(ends),
        new THREE.LineBasicMaterial({
          color: outputColor(i),
          transparent: true,
          opacity: 0.4,
        })
      )
    );
  }

  /* ---------- 描く ---------- */
  let queued = 0;
  let shadows = true;
  let seen = true;
  let started: number | null = null;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const watch = new IntersectionObserver((entries) => {
    seen = entries.at(-1)!.isIntersecting;
    if (seen) draw();
  });
  watch.observe(canvas);
  function draw(): void {
    if (queued === 0) queued = requestAnimationFrame(frame);
  }
  function frame(now: number): void {
    queued = 0;
    before(now);
    if (shadows) {
      shadows = false;
      scene.remove(over);
      light.update(renderer, scene);
      scene.add(over);
    }
    if (STAGE_SAMPLES[shared.uSample.value]!.moves && !still.matches) {
      started ??= now;
      shared.uTime.value = (now - started) / 1000;
      if (seen) draw();
    }
    renderer.render(scene, camera());
  }
  canvas.addEventListener("webglcontextrestored", () => {
    shadows = true;
    draw();
  });

  let size = "";
  return {
    ball,
    whole,
    fit(width, height) {
      if (width === 0 || height === 0 || size === `${width} ${height}`)
        return false;
      size = `${width} ${height}`;
      renderer.setSize(width, height, false);
      return true;
    },
    draw,
    play(sample) {
      shared.uSample.value = sampleIndex(sample);
      labels.visible = shared.uSample.value === 0;
      shared.uTime.value = 0;
      started = null;
      draw();
    },
    dispose() {
      watch.disconnect();
      cancelAnimationFrame(queued);
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
