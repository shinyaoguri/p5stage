/**
 * トップのヒーローの、組み替わり続ける立体のロゴを描く (#1221 / ADR 1221)。
 *
 * 形と動きの規則は `lib/home/logo-form.ts` が決める。ここは three.js の場面と、回す操作、
 * いつ描くかだけを受け持つ。**動くものが無い間は描かない** (組み替えと組み替えの間も止まる)。
 *
 * three.js を読むので、ページからは `start-logo.ts` が遅れて読み込む。
 */

import * as THREE from "three";

import {
  countCubes,
  cubeSize,
  depthAt,
  LEG_NEAR,
  LEG_RIGHT,
  LOGO_HEIGHT,
  LOGO_NEAR,
  LOGO_ORIGIN,
  makeLogoForm,
  MAX_CUBES,
  planMoves,
  type LogoForm,
  type LogoTransition,
} from "../../lib/home/logo-form";
import { drawLogoSkin, type LogoColors } from "./logo-skin";

/** 方眼の 1 目の長さ。32 目の方眼が、場面では一辺 2 になる。 */
const UNIT = 1 / 16;
const CENTER = 16;
/** 上に載る床 (p) の厚み (目)。 */
const LID = 0.5;
/** 白い灯りの半径 (目。ADR 0080 決定 2)。 */
const LIGHT_RADIUS = 6;

/** 組み替えにかける時間と、次の組み替えまで止まる時間 (秒)。 */
const MOVE_SECONDS = 1.3;
const REST_SECONDS = 1.7;

/** 視点の向き (度)。`az` は横回り (0 = 正面、-90 = 右の横)、`tilt` は真上からの傾き。 */
interface Pose {
  readonly az: number;
  readonly tilt: number;
}
const START: Pose = { az: -42, tilt: 66 };
/** 手を離したときに吸い付く向きまでの近さ (度)。 */
const SNAP = 13;
const DEGREE = Math.PI / 180;

const ease = (value: number): number => {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
};
/** 横回りの角度の、いちばん近い 90 度の倍数からの差。 */
const offQuarter = (az: number): number => az - Math.round(az / 90) * 90;
const freshSeed = (): number =>
  crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;

export interface LogoStageOptions {
  /** 色はトークンから読む。明暗が変わったら読み直す。 */
  readonly readColors: () => LogoColors;
  /** 動きを減らす設定。すべての動きを省き、すぐ次の姿を出す。 */
  readonly instant: () => boolean;
  /** 形が決まるたびに呼ぶ。 */
  readonly onForm: (form: LogoForm, cubes: number) => void;
  /** 描画の文脈を失ったとき (GPU の再起動など)。 */
  readonly onLost: () => void;
}

export interface LogoStage {
  /** 組み替わり続けるかどうか。止めると、いまの組み替えを終えてから止まる。 */
  setPlaying(playing: boolean): void;
  /** 画面に出ているか。出ていない間は何もしない。 */
  setVisible(visible: boolean): void;
  refreshColors(): void;
}

/** 描けない環境では例外を投げる (呼び出し側が平らなロゴを残す)。 */
export function createLogoStage(
  canvas: HTMLCanvasElement,
  options: LogoStageOptions
): LogoStage {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  /** 平らな図の視点。少しでも遠近が残ると、奥の立方体がずれて境から壁が細く見える。 */
  const flatCamera = new THREE.OrthographicCamera();

  /* ---------- 材質 ---------- */

  let colors = options.readColors();
  /** 1 で陰影を消し、平らなロゴと同じ塗りにする。 */
  const flat = { value: 0 };
  /** 立方体の稜線の濃さ。墨は光をほとんど返さず、線が無いと面の境が沈む。 */
  const outline = { value: 0 };
  /** 前の模様 (0) から次の模様 (1) への溶け具合。 */
  const blend = { value: 1 };

  const paint = (color: string, lined = false): THREE.MeshStandardMaterial => {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.8 });
    material.customProgramCacheKey = () => `logo-${lined}`;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { uFlat: flat, uOutline: outline });
      shader.vertexShader =
        `varying vec2 vFace;\n${shader.vertexShader}`.replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvFace = uv;"
        );
      const rim = `
        vec2 rim = min(vFace, 1.0 - vFace) / fwidth(vFace);
        float line = 1.0 - smoothstep(0.3, 1.2, min(rim.x, rim.y));
        outgoingLight = mix(outgoingLight, vec3(0.14), line * uOutline);`;
      shader.fragmentShader =
        `uniform float uFlat, uOutline;\nvarying vec2 vFace;\n${shader.fragmentShader}`.replace(
          "#include <opaque_fragment>",
          `${lined ? rim : ""}
        outgoingLight = mix(outgoingLight, diffuseColor.rgb, uFlat);
        #include <opaque_fragment>`
        );
    };
    return material;
  };
  const wallPaint = paint(colors.accent);
  const cubePaint = paint(colors.ink, true);
  const lidPaint = paint(colors.ink);
  const lightPaint = paint(colors.paper);

  /** 模様。絵は横から見た図に固定で、すべる立方体が絵の窓になる。 */
  const skins = [0, 1].map(() => {
    const surface = document.createElement("canvas");
    surface.width = surface.height = 1024;
    const context = surface.getContext("2d");
    if (context === null) throw new Error("2D の描画ができない");
    const texture = new THREE.CanvasTexture(surface);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return { context, texture, seed: 0 };
  }) as [Skin, Skin];
  const nextSkin = { value: skins[1].texture };
  const film = new THREE.MeshBasicMaterial({ map: skins[0].texture });
  film.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uNext: nextSkin, uBlend: blend });
    const side = (LOGO_HEIGHT * UNIT).toFixed(5);
    shader.vertexShader = shader.vertexShader.replace(
      "#include <uv_vertex>",
      `#include <uv_vertex>
      vec4 seat = instanceMatrix * vec4(position, 1.0);
      vMapUv = vec2(1.0 - seat.z, seat.y) / ${side};`
    );
    shader.fragmentShader =
      `uniform sampler2D uNext;\nuniform float uBlend;\n${shader.fragmentShader}`.replace(
        "#include <map_fragment>",
        "diffuseColor *= mix(texture2D(map, vMapUv), texture2D(uNext, vMapUv), uBlend);"
      );
  };
  const drawSkin = (skin: Skin, seed: number): void => {
    skin.seed = seed;
    drawLogoSkin(skin.context, seed, colors);
    skin.texture.needsUpdate = true;
  };

  /* ---------- 場面 ---------- */

  const add = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    cast = true
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  };
  // 床と 4 枚の壁。内側の面だけを塗るので、どこから見ても手前の壁は消え、奥の壁がロゴの地になる
  add(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), wallPaint, false);
  for (let i = 0; i < 4; i++) {
    const wall = new THREE.PlaneGeometry(2, 2)
      .translate(0, 0, -1)
      .rotateY((i * Math.PI) / 2)
      .translate(0, 1, 0);
    add(wall, wallPaint, false);
  }

  const outer = [
    [LOGO_ORIGIN, LOGO_ORIGIN],
    [LOGO_NEAR, LOGO_ORIGIN],
    [LOGO_NEAR, LOGO_NEAR],
    [LEG_RIGHT, LOGO_NEAR],
    [LEG_RIGHT, LEG_NEAR],
    [LOGO_ORIGIN, LEG_NEAR],
  ].map(
    ([x = 0, z = 0]) =>
      new THREE.Vector2((x - CENTER) * UNIT, (CENTER - z) * UNIT)
  );
  add(
    new THREE.ExtrudeGeometry(new THREE.Shape(outer), {
      depth: LID * UNIT,
      bevelEnabled: false,
    })
      .rotateX(-Math.PI / 2)
      .translate(0, LOGO_HEIGHT * UNIT, 0),
    lidPaint
  );
  // 床にほとんど沈める。厚みが出ると、正面から見た 5 の上端に細い線が付く
  add(
    new THREE.CylinderGeometry(
      LIGHT_RADIUS * UNIT,
      LIGHT_RADIUS * UNIT,
      0.006,
      96
    ).translate(0, (LOGO_HEIGHT + LID) * UNIT - 0.002, 0),
    lightPaint
  );

  const instanced = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material
  ): THREE.InstancedMesh => {
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_CUBES);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  };
  const cubes = instanced(
    new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
    cubePaint
  );
  cubes.castShadow = cubes.receiveShadow = true;
  /** 立方体の右と左の面。面の境でちらつかないよう、わずかに浮かせる。 */
  const sides = [1, -1].map((dir) => ({
    dir,
    mesh: instanced(
      new THREE.PlaneGeometry(1, 1)
        .rotateY((dir * Math.PI) / 2)
        .translate(dir * 0.503, 0.5, 0),
      film
    ),
  }));

  scene.add(new THREE.HemisphereLight("#ffffff", "#9aa5a2", 1));
  const keyLight = new THREE.DirectionalLight("#ffffff", 2);
  const fillLight = new THREE.DirectionalLight("#ffffff", 0.8);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.normalBias = 0.004;
  Object.assign(keyLight.shadow.camera, {
    left: -2,
    right: 2,
    top: 2,
    bottom: -2,
    near: 0.1,
    far: 9,
  });
  scene.add(keyLight, fillLight);

  /* ---------- 状態 ---------- */

  let form = makeLogoForm(freshSeed());
  /** 進行中の組み替え。無ければ、いまの形のまま止まっている。 */
  let transition: LogoTransition = planMoves(form, form);
  let progress = 1;
  let playing = false;
  let visible = false;
  let restTimer: number | undefined;

  let { az, tilt } = START;
  let goal: Pose | null = null;
  let spin = 0;
  let held = false;
  let queued = false;
  /** 前のコマから続けて描いているか。止まっていた後の 1 コマ目は、止まっていた時間を進めない。 */
  let running = false;
  let last = 0;

  /* ---------- 立方体を置く ---------- */

  const place = new THREE.Matrix4();
  const nowhere = new THREE.Matrix4().makeScale(0, 0, 0);
  function placeCubes(): void {
    const { detail, moves } = transition;
    const size = cubeSize(detail);
    const edge = size * UNIT;
    const depths = moves.map((move) => depthAt(move, progress));
    const key = (col: number, row: number, depth: number): string =>
      `${col},${row},${depth}`;
    const taken = new Set(
      moves.map(({ col, row }, i) => key(col, row, depths[i] ?? 0))
    );
    const drawn = new Set<string>();
    let count = 0;
    moves.forEach(({ col, row }, i) => {
      const depth = depths[i] ?? 0;
      const id = key(col, row, depth);
      // 同じ場所に重なった分は描かない
      if (drawn.has(id)) return;
      drawn.add(id);
      place
        .makeScale(edge, edge, edge)
        .setPosition(
          (LOGO_ORIGIN + (col + 0.5) * size - CENTER) * UNIT,
          row * edge,
          (LOGO_NEAR - (depth + 0.5) * size - CENTER) * UNIT
        );
      cubes.setMatrixAt(count, place);
      for (const { dir, mesh } of sides) {
        // 隣の立方体に隠れる絵は、つなぎ目から漏れるので描かない
        const hidden = taken.has(key(col + dir, row, depth));
        mesh.setMatrixAt(count, hidden ? nowhere : place);
      }
      count += 1;
    });
    for (const mesh of [cubes, ...sides.map((side) => side.mesh)]) {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /* ---------- 組み替え ---------- */

  function announce(): void {
    options.onForm(form, countCubes(form));
  }
  function startMove(): void {
    const next = makeLogoForm(freshSeed());
    transition = planMoves(form, next);
    form = next;
    progress = 0;
    skins.reverse();
    drawSkin(skins[1], next.seed);
    film.map = skins[0].texture;
    nextSkin.value = skins[1].texture;
    announce();
    ask();
  }
  function endMove(): void {
    // 分けていた立方体を、その形の細かさの立方体にまとめる
    transition = planMoves(form, form);
    progress = 1;
    placeCubes();
    schedule();
  }
  function schedule(): void {
    window.clearTimeout(restTimer);
    if (!playing || !visible || progress < 1) return;
    restTimer = window.setTimeout(startMove, REST_SECONDS * 1000);
  }

  /* ---------- 回す ---------- */

  function turn(dx: number, dy: number): void {
    goal = null;
    az += dx;
    tilt = Math.min(90, Math.max(0, tilt + dy));
    ask();
  }
  /** p・5・横の向きの近くで手を離したら、そこへ吸い付く。 */
  function settle(): void {
    if (tilt < SNAP) goal = { az: Math.round(az / 360) * 360, tilt: 0 };
    else if (Math.hypot(offQuarter(az), 90 - tilt) < SNAP) {
      goal = { az: Math.round(az / 90) * 90, tilt: 90 };
    }
    ask();
  }
  function advancePose(dt: number): void {
    if (!held && spin !== 0) {
      az += spin * dt * 60;
      spin *= 0.9 ** (dt * 60);
      if (Math.abs(spin) < 0.05) {
        spin = 0;
        settle();
      }
    }
    if (goal === null) return;
    const k = options.instant() ? 1 : 1 - Math.exp(-dt * 9);
    az += (goal.az - az) * k;
    tilt += (goal.tilt - tilt) * k;
    if (Math.hypot(goal.az - az, goal.tilt - tilt) < 0.05) {
      ({ az, tilt } = goal);
      goal = null;
    }
  }

  let grab: { id: number; x: number; y: number } | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    if (grab !== null || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    grab = { id: event.pointerId, x: event.clientX, y: event.clientY };
    held = true;
    spin = 0;
  });
  canvas.addEventListener("pointermove", (event) => {
    if (grab === null || event.pointerId !== grab.id) return;
    const dx = (event.clientX - grab.x) * 0.45;
    turn(dx, (grab.y - event.clientY) * 0.4);
    spin = dx * 0.6;
    grab = { id: grab.id, x: event.clientX, y: event.clientY };
  });
  const release = (event: PointerEvent): void => {
    if (grab === null || event.pointerId !== grab.id) return;
    grab = null;
    held = false;
    if (options.instant() || Math.abs(spin) < 0.6) {
      spin = 0;
      settle();
    } else ask();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = {
      ArrowLeft: [-8, 0],
      ArrowRight: [8, 0],
      ArrowUp: [0, -6],
      ArrowDown: [0, 6],
    }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    turn(step[0] ?? 0, step[1] ?? 0);
  });

  /* ---------- 描く ---------- */

  /** 視点と光を、いまの向きに合わせる。描くのに使う視点を返す。 */
  function aim(width: number, height: number): THREE.Camera {
    const wide = width / height;
    // 真上と真横のそばでは、遠近と陰影を消して平らな図につなげる
    const above = 1 - ease((tilt - 2) / 16);
    const level = 1 - ease((Math.hypot(offQuarter(az), 90 - tilt) - 2) / 16);
    const plain = Math.max(above, level);
    const fov = 30 * (0.3 / 30) ** plain;
    const fit = (1.62 * (1 - plain) + 1.06 * plain) / Math.min(1, wide);
    const distance = fit / Math.tan((fov * DEGREE) / 2);
    const lookAt = (0.82 + 0.18 * level) * (1 - above);
    const a = az * DEGREE;
    const p = tilt * DEGREE;
    camera.fov = fov;
    camera.aspect = wide;
    camera.near = Math.max(0.1, distance - 6);
    camera.far = distance + 8;
    camera.position.set(
      -Math.sin(a) * Math.sin(p) * distance,
      lookAt + Math.cos(p) * distance,
      Math.cos(a) * Math.sin(p) * distance
    );
    camera.up.set(
      Math.sin(a) * Math.cos(p),
      Math.sin(p),
      -Math.cos(a) * Math.cos(p)
    );
    camera.lookAt(0, lookAt, 0);
    camera.updateProjectionMatrix();
    flatCamera.position.copy(camera.position);
    flatCamera.quaternion.copy(camera.quaternion);
    Object.assign(flatCamera, {
      left: -fit * wide,
      right: fit * wide,
      top: fit,
      bottom: -fit,
      near: camera.near,
      far: camera.far,
    });
    flatCamera.updateProjectionMatrix();
    // 光は見る人に付いて回る。どの向きでも、手前の面が沈まない
    keyLight.position.set(
      -Math.sin(a - 0.75) * 2.6,
      3.6,
      Math.cos(a - 0.75) * 2.6
    );
    fillLight.position.set(-Math.sin(a + 0.9) * 3, 1.2, Math.cos(a + 0.9) * 3);
    flat.value = plain;
    outline.value = 0.8 * (1 - plain);
    return plain === 1 ? flatCamera : camera;
  }
  function frame(now: number): void {
    queued = false;
    if (!visible) {
      running = false;
      return;
    }
    // 1 コマが重い端末でも実際の時間で進める。長く固まった後だけは飛ばさない
    const dt = running ? Math.min(0.25, (now - last) / 1000) : 1 / 60;
    last = now;
    advancePose(dt);
    if (progress < 1) {
      progress = options.instant()
        ? 1
        : Math.min(1, progress + dt / MOVE_SECONDS);
      blend.value = ease(progress);
      if (progress === 1) endMove();
      else placeCubes();
    }
    const { clientWidth: width, clientHeight: height } = canvas;
    if (width > 0 && height > 0) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(width, height, false);
      renderer.render(scene, aim(width, height));
    }
    running = progress < 1 || goal !== null || (spin !== 0 && !held);
    if (running) ask();
  }
  function ask(): void {
    if (queued || !visible) return;
    queued = true;
    requestAnimationFrame(frame);
  }

  canvas.addEventListener("webglcontextlost", () => {
    visible = false;
    window.clearTimeout(restTimer);
    options.onLost();
  });
  new ResizeObserver(ask).observe(canvas);
  drawSkin(skins[0], form.seed);
  drawSkin(skins[1], form.seed);
  placeCubes();
  announce();

  return {
    setPlaying(value) {
      playing = value;
      if (value && visible && progress === 1) startMove();
      else schedule();
    },
    setVisible(value) {
      visible = value;
      schedule();
      ask();
    },
    refreshColors() {
      colors = options.readColors();
      wallPaint.color.set(colors.accent);
      cubePaint.color.set(colors.ink);
      lidPaint.color.set(colors.ink);
      lightPaint.color.set(colors.paper);
      for (const skin of skins) drawSkin(skin, skin.seed);
      ask();
    },
  };
}

interface Skin {
  readonly context: CanvasRenderingContext2D;
  readonly texture: THREE.CanvasTexture;
  seed: number;
}
