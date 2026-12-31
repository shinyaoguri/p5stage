/**
 * ステージのページの、回せる模型 (#1629 / ADR 1629)。映像が映る所に、作品の代わりのテストパターンを出す。
 *
 * 面と出力の当たり方は Cast と同じ `Venue` から作るので、面の数え方と番号がそろう。動きがあるときだけ描く。
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { MAX_OUTPUTS, type StageScene } from "../../lib/stages/model";
import type { Venue, VenueSurface } from "../../lib/stages/venue-view";
import { LIGHT_GLSL, LightMap } from "./light-map";
import { lensCameras, litSpots, type LitSpot } from "./lit-spots";

export type StageAngle = "all" | "audience" | "top";

/** 出力の色。テーマの色は明るい地で暗く沈むので、暗い会場で見分けられる色相を並べる。 */
const HUES = [170, 212, 40, 128, 325, 265, 14, 72];
export const outputTone = (index: number) =>
  new THREE.Color().setHSL(HUES[index % HUES.length]! / 360, 0.75, 0.6);

/** 開いたときに、回せることを見せる動き。 */
const INTRO = { angle: 0.55, ms: 1100 };
/** キー 1 回で回す角度と、拡大の割合。 */
const KEY = { turn: Math.PI / 24, zoom: 1.12 };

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

/** 映る所は出力の色の市松。重なる所は、届いている出力の色を 1 ますずつ交互に出す。 */
const FRAGMENT = /* glsl */ `
  uniform vec3 uPlain;
  uniform vec3 uTone[${MAX_OUTPUTS}];
  uniform vec4 uScreen[${MAX_OUTPUTS}];
  uniform bool uScreened;
  uniform float uCell;
  varying vec2 vPlace;
  varying vec3 vWorld;
  varying vec3 vNormal;
  ${LIGHT_GLSL}

  void main() {
    vec3 n = normalize(vNormal);
    float shade = 0.6 + 0.4 * max(dot(n, normalize(vec3(0.35, 0.85, 0.45))), 0.0);
    vec3 color = uPlain * shade;
    if (gl_FrontFacing) {
      int found[${MAX_OUTPUTS}];
      int count = 0;
      for (int i = 0; i < ${MAX_OUTPUTS}; i++) {
        vec4 r = uScreen[i];
        bool on = uScreened
          ? all(greaterThan(vPlace, r.xy)) && all(lessThan(vPlace, r.zw))
          : lightAt(i, vWorld, n);
        if (on) found[count++] = i;
      }
      if (count > 0) {
        vec2 cell = floor(vPlace / uCell);
        float at = cell.x + cell.y;
        vec3 tone = uTone[found[int(mod(at, float(count)))]];
        float dark = mod(floor(at / float(count)), 2.0);
        vec2 off = abs(fract(vPlace / uCell + 0.5) - 0.5) * uCell;
        vec2 line = 1.0 - smoothstep(vec2(uCell * 0.02), vec2(uCell * 0.02) + fwidth(vPlace), off);
        color = tone * mix(0.42, 0.62, dark) * (0.75 + 0.25 * shade);
        color = mix(color, tone, 0.8 * max(line.x, line.y));
      }
    } else {
      color *= 0.6;
    }
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }`;

/** 出力の番号の札。とがった先が、映像の上。 */
function numberTexture(
  text: string,
  fill: string,
  ink: string
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = fill;
    g.beginPath();
    g.arc(128, 150, 100, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.moveTo(128, 4);
    g.lineTo(84, 66);
    g.lineTo(172, 66);
    g.fill();
    g.fillStyle = ink;
    g.font = `700 ${text.length > 1 ? 112 : 140}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, 128, 158);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

const vec = (v: readonly [number, number, number]) => new THREE.Vector3(...v);

/** 面の座標で見た、画面の範囲 (左・上・右・下)。出力ごとに、その面に映さなければ null。 */
function screensOn(
  { outputs }: Venue,
  code: string,
  face: VenueSurface
): (THREE.Vector4 | null)[] {
  return outputs.map((o) => {
    if (o.kind === "projector" || o.surface !== code) return null;
    const { center, width, height } = o.kind === "flat" ? o.lit : face;
    const from = vec(center).sub(vec(face.center));
    const [x, y] = [from.dot(vec(face.right)), from.dot(vec(face.down))];
    return new THREE.Vector4(
      x - width / 2,
      y - height / 2,
      x + width / 2,
      y + height / 2
    );
  });
}

/** WebGL を使えなければ投げる。`onAngle` は、決まった視点から離れたら null で呼ぶ。 */
export function mountStageView(
  canvas: HTMLCanvasElement,
  venue: Venue,
  { seat, solids }: Pick<StageScene, "seat" | "solids">,
  onAngle: (angle: StageAngle | null) => void
): { look: (angle: StageAngle) => void } {
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const [ink, paper] = [token("--ink"), token("--paper")];
  const { mesh, surfaces, outputs } = venue;

  // 止まっている模型を触らずに通り過ぎるスクロールは、ページに渡す。OrbitControls より先に聞く。
  canvas.addEventListener("wheel", (event) => {
    if (!event.ctrlKey && document.activeElement !== canvas)
      event.stopImmediatePropagation();
  });
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(ink);

  /** 光を遮る面だけを入れる。線・番号・機器は `over` に入れ、影を描くときは外す。 */
  const scene = new THREE.Scene();
  const over = new THREE.Group();
  const ball = new THREE.Box3()
    .setFromArray([...mesh.points])
    .getBoundingSphere(new THREE.Sphere());
  const whole = Math.max(0.01, ball.radius * 2);
  const tones = outputs.map((_, i) => outputTone(i));

  /* ---------- 面 ---------- */
  const cameras = lensCameras(venue);
  const light = new LightMap(cameras);
  const slots = Array.from({ length: MAX_OUTPUTS }, (_, i) => i);
  const shared = {
    ...light.uniforms,
    uPlain: { value: new THREE.Color(paper).multiplyScalar(0.16) },
    uTone: { value: slots.map((i) => tones[i] ?? new THREE.Color()) },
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
    // ますは全体でそろえ、小さい面では半分ずつ細かくして、どの面でも市松に見せる。
    let cell = whole / 14;
    const short = Math.max(whole / 1000, Math.min(face.width, face.height));
    while (cell * 2.5 > short) cell /= 2;
    const screens = screensOn(venue, code, face);
    const one = new THREE.Mesh(
      geometry,
      new THREE.ShaderMaterial({
        uniforms: {
          ...shared,
          uCell: { value: cell },
          uScreened: { value: screens.some(Boolean) },
          uScreen: {
            value: slots.map((i) => screens[i] ?? new THREE.Vector4()),
          },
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
  const numbers = outputs.map((_, i) =>
    numberTexture(String(i + 1), paper, ink)
  );
  const put = ({ surface, output, at, size }: LitSpot) => {
    const face = surfaces.get(surface)!;
    const right = vec(face.right);
    const up = vec(face.down).negate();
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({
        map: numbers[output]!,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    );
    label.applyMatrix4(
      new THREE.Matrix4()
        .makeBasis(right, up, right.clone().cross(up))
        .setPosition(...at)
    );
    over.add(label);
  };
  for (const spot of litSpots(venue, cameras, whole / 45)) put(spot);

  /* ---------- プロジェクタ ---------- */
  const ray = new THREE.Raycaster();
  for (const [i, lens] of cameras) {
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
        map: numberTexture(String(i + 1), tones[i]!.getStyle(), ink),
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
          color: tones[i]!,
          transparent: true,
          opacity: 0.4,
        })
      )
    );
  }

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

  /* ---------- 描く ---------- */
  let queued = 0;
  let shadows = true;
  let intro: { left: number; last: number | null } | null = null;
  function draw(): void {
    if (queued === 0) queued = requestAnimationFrame(frame);
  }
  function frame(now: number): void {
    queued = 0;
    if (intro !== null) {
      const was = (intro.left / INTRO.ms) ** 3;
      intro.left = Math.max(0, intro.left - (now - (intro.last ?? now)));
      intro.last = now;
      const left = (intro.left / INTRO.ms) ** 3;
      if (intro.left === 0) intro = null;
      rotate((was - left) * INTRO.angle);
    }
    orbit.update();
    if (shadows) {
      shadows = false;
      scene.remove(over);
      light.update(renderer, scene);
      scene.add(over);
    }
    renderer.render(scene, camera);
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

  canvas.addEventListener("webglcontextrestored", () => {
    shadows = true;
    draw();
  });
  let size = "";
  function fit(): void {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (width === 0 || height === 0 || size === `${width} ${height}`) return;
    size = `${width} ${height}`;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    intro = null;
    if (angle !== null) place(angle);
    draw();
  }
  fit();
  new ResizeObserver(fit).observe(canvas);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    rotate(-INTRO.angle);
    intro = { left: INTRO.ms, last: null };
  }
  draw();

  return {
    look(name) {
      intro = null;
      angle = name;
      place(name);
      onAngle(name);
      draw();
    },
  };
}
