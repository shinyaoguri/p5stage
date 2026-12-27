/** #906 案 C。深度で影を描き、面積の割合は WebGL がない端末でも光線で計算する。 */
import { TITLE_MAX_LENGTH } from "../../lib/sketches/sketch";
import {
  changes,
  MAX_POINTS,
  MAX_OUTPUTS,
  MAX_SOLIDS,
  nextPointCode,
  projectorCode,
  type PointDef,
  type StageScene,
  type SolidDef,
  single,
  type SolidKind,
  type ProjectorDef,
  type RoomDef,
  type Vec3,
} from "../../lib/stages/model";
import {
  contains,
  newRoom,
  nextRoomCode,
  planeOf,
  ROOM_MAX,
  ROOM_MIN,
  ROOM_SIDES,
  roomFace,
  roomSides,
  validSize,
  withRooms,
  type RoomSide,
  type RoomSize,
} from "../../lib/stages/room";
import { polygons, triangles } from "./shapes";
import { groupFaces, type Surface, type ModelMesh } from "./mesh";
import { blockers, shadowSide } from "./occlusion";
import { disposeTag, makeTag } from "./markers";
import { mountAlign } from "./align";
import { mountBuild } from "./build-form";
import { mountCalibrate, type Target } from "./calibrate-form";
import { mountGuide, type Step } from "./guide";
import { History } from "./history";
import {
  INCH,
  roughProjector,
  roughProjectors,
} from "../../lib/stages/display-row";
import { stageGuideMessages } from "../../lib/i18n/stage-guide";
import { mountMeasure, spotsOf, type Subject } from "./measure";
import { stageEditorMessages } from "../../lib/i18n/stage-editor";
import { stageNames } from "../../lib/i18n/stage-names";
import { mappingHistory } from "../../scripts/cast/shortcut";
import { pageLocale } from "../../scripts/ui/page-locale";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

const t = stageEditorMessages(pageLocale());
/** 保存した識別子と名前を見せるとき。`data-*` と保存するデータには元の値を使う。 */
const names = stageNames(pageLocale());

const NEAR = 0.05;
const FAR = 40;
const deg = THREE.MathUtils.degToRad;
const toDeg = THREE.MathUtils.radToDeg;

interface Hit {
  /** 光が届く面積 (m²) */
  area: number;
  /** 面積に対する割合 */
  frac: number;
  /** 細かさ (1 m あたりの画素) */
  ppm: number;
  /** 光が届く所の中心 (プロジェクタの像の座標、-1〜1) */
  cx: number;
  cy: number;
}

interface Face {
  id: string;
  /** 一覧と略図で見せる印。 */
  shown: string;
  code: string;
  label: string;
  solid: Solid;
  pts: THREE.Vector3[];
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  line: THREE.LineSegments;
  indices?: number[];
  sampleNormals: THREE.Vector3[];
  area: number;
  samples: THREE.Vector3[];
  weights: number[];

  idColor: THREE.Color;
  panelMat: THREE.MeshBasicMaterial;
  hits: Hit[];
}

interface Solid {
  id: string;
  code: string;
  name: string;
  hash?: string;
  groups?: number[][];
  outline?: SolidDef["outline"];
  kind: SolidKind;
  room: boolean;
  /** この面を束ねる部屋。独立した立体には無い。 */
  owner?: Room;
  floorTone: boolean;
  /** ディスプレイに送る映像の大きさ。ほかの立体には無い。 */
  pixels?: [number, number];
  screen?: Screen;
  params: Record<string, number>;
  group: THREE.Group;
  faces: Face[];
}

/** 面は solids にも並ぶ。ここでは置き方と寸法だけを持ち、面を求め直す (ADR 1124)。 */
interface Room extends Record<RoomSize, number> {
  code: string;
  /** 左奥の床の隅。移動の道具をここに付ける。 */
  corner: THREE.Group;
  faces: Map<RoomSide, Solid>;
}

/** 映像を送る先としての番号と色。プロジェクタの後にディスプレイを続けて数える。 */
interface Output {
  n: number;
  colorVar: string;
  width: number;
  height: number;
}
/** ディスプレイに映すテスト図形。 */
interface Screen extends Output {
  picture: HTMLCanvasElement;
  texture: THREE.Texture;
}

interface Projector extends Output {
  code: string;
  target: Vec3;
  id: string;
  throwRatio: number;
  shiftV: number;
  mount: string;
  rough: boolean;
  cam: THREE.PerspectiveCamera;
  group: THREE.Group;
  pickables: THREE.Object3D[];
  beam: THREE.LineSegments;
  frame: THREE.LineLoop;
  pattern: HTMLCanvasElement;
  faceCount: number;
  partialCount: number;
}

/** 現地で測る目印。面を持たないので、光の計算には現れない (ADR 1130)。 */
interface Point {
  code: string;
  name: string;
  group: THREE.Group;
  tag: THREE.Sprite;
}

type Selection =
  | { type: "solid"; solid: Solid }
  | { type: "room"; room: Room }
  | { type: "face"; face: Face }
  | { type: "projector"; projector: Projector }
  | { type: "point"; point: Point }
  | { type: "seat" }
  | null;

/** 出力の色は、意味の色のうち重なり (`--fg`) と映らない (`--danger`) を避けて選ぶ。 */
const OUTPUT_COLOR_VARS = ["--accent", "--info", "--warn", "--ok"];
const outputColor = (n: number) =>
  OUTPUT_COLOR_VARS[(n - 1) % OUTPUT_COLOR_VARS.length]!;
/** 実寸と解像度の縦横比が、この割合を超えて違えば知らせる。 */
const ASPECT_GAP = 0.02;

/** 実際の会場から作るときの始まり。測っていない物は置かない (ADR 1144)。 */
export function emptyScene(projectors: number): StageScene {
  return {
    seat: [0.3, 0, 2.2],
    solids: [],
    rooms: [],
    projectors: roughProjectors(projectors),
  };
}

export function newScene(): StageScene {
  // eslint-disable-next-line p5stage/both-languages -- 保存する識別子と既定の名前。見せるときに stage-names.ts で訳す
  const { room, solids } = newRoom("部屋");
  return {
    seat: [0.3, 0, 2.2],
    solids,
    rooms: [room],
    projectors: [
      {
        pos: [0, 2.85, 2.4],
        target: [0, 1.5, -3],
        width: 1920,
        height: 1080,
        throwRatio: 1.3,
        // eslint-disable-next-line p5stage/both-languages -- 保存する識別子と既定の名前。見せるときに stage-names.ts で訳す
        mount: "天井・正面",
      },
    ],
  };
}

function solid(
  code: string,
  name: string,
  kind: SolidKind,
  params: Record<string, number>,
  pos: Vec3,
  rot?: Vec3
): SolidDef {
  return { code, name, kind, params, pos, rot };
}

const tg = stageGuideMessages(pageLocale());
const esc = (s: string) =>
  s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c
  );
const pct = (x: number) =>
  x >= 0.995 ? "100" : x < 0.01 ? "<1" : String(Math.round(x * 100));
const fmt = (x: number, d = 2) => x.toFixed(d);
/** 採寸値を mm まで出す。cm で足りるときはほかの欄と同じ桁にそろえる。 */
const metres = (x: number) =>
  fmt(Math.abs(x) < 0.0005 ? 0 : x, 3).replace(/0$/, "");
/** 割り切れない角度は小数点以下 2 桁まで出す。 */
const angle = (rad: number) => {
  const n = Number(toDeg(rad).toFixed(2));
  return String(n === 0 ? 0 : n);
};
const lit = (h: Hit | undefined) => !!h && h.frac > 0.005;

const VERT = /* glsl */ `
  varying vec2 vUv; varying vec3 vW; varying vec3 vN;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vW = w.xyz;vUv=uv;
    vN = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const FRAG = /* glsl */ `
  uniform int uMode; uniform vec3 uBase; uniform vec3 uFaceColor; uniform float uSel; uniform float uTime;
  uniform float uOn[16]; uniform mat4 uPM[16]; uniform vec3 uPP[16]; uniform vec3 uPC[16];
  uniform sampler2D uDepth;uniform sampler2D uMap;uniform bool uMapped;
  uniform sampler2D uPattern;uniform bool uScreen;uniform vec3 uScreenColor;
  uniform float uNear; uniform float uFar;
  uniform vec3 uNone; uniform vec3 uOver; uniform vec3 uSelColor;
  varying vec2 vUv; varying vec3 vW; varying vec3 vN;

  float lin(float z) { float n = z * 2.0 - 1.0; return (2.0 * uNear * uFar) / (uFar + uNear - n * (uFar - uNear)); }

  float lit(vec2 tile, mat4 M, vec3 P, vec3 n, out vec2 uv, out float facing) {
    vec3 L = normalize(P - vW);
    facing = dot(n, L);
    uv = vec2(0.0);
    if (facing <= 0.02) return 0.0;
    vec4 c = M * vec4(vW, 1.0);
    if (c.w <= 0.0) return 0.0;
    vec3 ndc = c.xyz / c.w;
    if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) return 0.0;
    uv = (tile + clamp(ndc.xy * 0.5 + 0.5,0.001,0.999)) * 0.25;
    float stored = lin(texture2D(uDepth, uv).r);
    float here = lin(ndc.z * 0.5 + 0.5);
    return here <= stored + 0.03 + 0.02 * here ? 1.0 : 0.0;
  }

  void main() {
    vec3 n = normalize(vN);
    float shade = 0.6 + 0.4 * max(dot(n, normalize(vec3(0.35, 0.85, 0.45))), 0.0);
    vec3 base = uBase * shade;if(uMapped)base*=texture2D(uMap,vUv).rgb;
    float cnt = 0.0; vec3 sum = vec3(0.0); vec3 one = vec3(0.0);
    vec2 uv; float f; float v;
    if(uScreen){cnt=1.0;one=uScreenColor;}
    for(int i=0;i<16;i++){
      if(uOn[i] < 0.5) break;
      v=lit(vec2(float(i%4),float(i/4)),uPM[i],uPP[i],n,uv,f);
      if(v>0.5){cnt+=1.0;sum+=texture2D(uPattern,uv).rgb*(0.35+0.65*f);one=uPC[i];}
    }

    vec3 col;
    if (uMode == 0) {
      col = uScreen ? texture2D(uMap,vUv).rgb + sum * 0.5 : base * 0.42 + sum;
    } else if (uMode == 1) {
      if (cnt < 0.5) {
        float h = step(0.5, fract((vW.x + vW.y + vW.z) * 6.0));
        col = mix(uNone * 0.35, uNone * 0.6, h) * shade;
      } else if (cnt < 1.5) {
        col = mix(base * 0.35, one, 0.72) * shade;
      } else {
        col = uOver * shade;
      }
    } else {
      col = uFaceColor * shade;
    }
    if (uSel > 0.5) {
      float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
      col = mix(col, uSelColor, uSel > 1.5 ? 0.25 + 0.15 * pulse : 0.14);
    }
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }`;

export function mountStageEditor(
  root: HTMLElement,
  source: StageScene,
  initialVersion: number,
  models: Map<string, ModelMesh>
) {
  const initial = withRooms(source);
  const part = <T extends HTMLElement = HTMLElement>(name: string) => {
    const el = root.querySelector<T>(`[data-part="${name}"]`);
    if (!el) throw new Error(`stage editor: [data-part="${name}"] が無い`);
    return el;
  };
  const viewport = part("model-view");
  const treeEl = part("tree");
  const insEl = part("settings");
  const statusEl = part("status");
  const pvStage = part("pview-stage");
  const disposers: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(
    el: HTMLElement | Window,
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void
  ) => {
    el.addEventListener(type, fn as EventListener);
    disposers.push(() => el.removeEventListener(type, fn as EventListener));
  };

  /* ---------- colors from the design tokens ---------- */
  const tokens = getComputedStyle(root);
  const token = (name: string) =>
    tokens.getPropertyValue(name).trim() || "#808080";
  const colorOf = (name: string) => new THREE.Color(token(name));

  /* ---------- renderers ---------- */
  let renderer: THREE.WebGLRenderer | null = null;
  let panelRenderer: THREE.WebGLRenderer | null = null;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
    panelRenderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    renderer?.dispose();
    renderer = null;
    panelRenderer = null;
    part("fallback").hidden = false;
  }
  const canvas = renderer?.domElement;
  if (renderer && canvas) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(colorOf("--ink"));
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", t.canvas);
    canvas.dataset.part = "canvas";
    viewport.insertBefore(canvas, viewport.firstChild);
  }
  if (panelRenderer) {
    panelRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    panelRenderer.setClearColor(colorOf("--ink"));
    panelRenderer.domElement.setAttribute("aria-hidden", "true");
    pvStage.appendChild(panelRenderer.domElement);
  }
  const pvOverlay = document.createElement("canvas");
  pvOverlay.setAttribute("aria-hidden", "true");
  pvStage.appendChild(pvOverlay);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 200);
  let redraw = true;
  let shadows = true;
  let panel = true;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  function invalidate() {
    redraw = true;
  }
  const orbit = canvas ? new OrbitControls(camera, canvas) : null;
  if (orbit) {
    orbit.addEventListener("change", invalidate);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.12;
  }
  const grid = new THREE.GridHelper(
    20,
    40,
    colorOf("--rule"),
    colorOf("--surface")
  );
  grid.position.y = -0.002;
  scene.add(grid);

  /* ---------- face materials ---------- */
  // WebGL 2 の最小テクスチャユニット数でも16出力の重なりを見られるよう、
  // 深度とテスト図形をそれぞれ 4 × 4 の1枚にまとめる。
  const tile = 512;
  const side = 4 * tile;
  const sheet = document.createElement("canvas");
  sheet.width = sheet.height = side;
  const patterns = new THREE.CanvasTexture(sheet);
  patterns.colorSpace = THREE.SRGBColorSpace;
  const atlas = new THREE.WebGLRenderTarget(side, side);
  atlas.depthTexture = new THREE.DepthTexture(side, side);
  atlas.scissorTest = true;
  const shared = {
    uMode: { value: 0 },
    uOn: { value: new Float32Array(MAX_OUTPUTS) },
    uPM: {
      value: Array.from({ length: MAX_OUTPUTS }, () => new THREE.Matrix4()),
    },
    uPP: {
      value: Array.from({ length: MAX_OUTPUTS }, () => new THREE.Vector3()),
    },
    uPC: {
      value: Array.from({ length: MAX_OUTPUTS }, () => new THREE.Color()),
    },
    uDepth: { value: atlas.depthTexture },
    uPattern: { value: patterns },
    uNear: { value: NEAR },
    uFar: { value: FAR },
    uTime: { value: 0 },
    uNone: { value: colorOf("--danger") },
    uOver: { value: colorOf("--paper") },
    uSelColor: { value: colorOf("--accent") },
  };
  const plaster = colorOf("--paper");
  const floorColor = plaster.clone().multiplyScalar(0.55);
  function faceMaterial(
    kind: SolidKind,
    base: THREE.Color,
    texture?: THREE.Texture | null
  ) {
    return new THREE.ShaderMaterial({
      uniforms: {
        ...shared,
        uBase: { value: base.clone() },
        uMap: { value: texture ?? null },
        uMapped: { value: !!texture },
        uScreen: { value: false },
        uScreenColor: { value: new THREE.Color() },
        uFaceColor: { value: new THREE.Color() },
        uSel: { value: 0 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      // 編集中は壁の裏から中を見通せるよう、見せる側は表だけにする。
      side: THREE.FrontSide,
      shadowSide: shadowSide(kind),
    });
  }
  const castingSide = (o: THREE.Object3D) =>
    (o instanceof THREE.Mesh && (o.material as THREE.Material).shadowSide) ||
    THREE.FrontSide;
  // 全部の面をこの 1 つで描くので、光を遮る向きは面ごとに直前で写す。
  const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false });
  depthMat.onBeforeRender = (_renderer, _scene, _camera, _geometry, object) => {
    depthMat.side = castingSide(object);
  };
  const lineMatMain = new THREE.LineBasicMaterial({
    color: colorOf("--ink"),
    transparent: true,
    opacity: 0.55,
  });
  const lineMatPanel = new THREE.LineBasicMaterial({
    color: colorOf("--paper"),
  });
  const lineMatSel = new THREE.LineBasicMaterial({
    color: colorOf("--accent"),
    depthTest: false,
  });

  /* ---------- solids and faces ---------- */
  const solids: Solid[] = [];
  const rooms: Room[] = [];
  /** 一覧で開いている立体と部屋 */
  const expanded = new Set<string>();
  let faces: Face[] = [];
  let seq = 0;
  function triArea(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
    return (
      new THREE.Vector3()
        .subVectors(b, a)
        .cross(new THREE.Vector3().subVectors(c, a))
        .length() / 2
    );
  }

  /** 三角形を面積の等しい小三角形に割り、その重心を点として打つ (当たり方を数える点)。 */
  function sampleTriangle(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    out: THREE.Vector3[],
    wOut: number[]
  ) {
    const area = triArea(a, b, c);
    const n = Math.max(1, Math.min(16, Math.ceil(Math.sqrt(area) * 7)));
    const w = area / (n * n);
    const ab = new THREE.Vector3().subVectors(b, a),
      ac = new THREE.Vector3().subVectors(c, a);
    const push = (s: number, t: number) => {
      out.push(a.clone().addScaledVector(ab, s).addScaledVector(ac, t));
      wOut.push(w);
    };
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        push((i + 1 / 3) / n, (j + 1 / 3) / n);
        if (i + j < n - 1) push((i + 2 / 3) / n, (j + 2 / 3) / n);
      }
    }
  }

  function disposeFaces(s: Solid) {
    for (const f of s.faces) {
      s.group.remove(f.mesh, f.line);
      f.mesh.geometry.dispose();
      f.mesh.material.dispose();
      f.line.geometry.dispose();
      f.panelMat.dispose();
    }
    s.screen?.texture.dispose();
    s.screen = undefined;
    s.faces = [];
  }

  function buildFaces(s: Solid) {
    disposeFaces(s);
    const idx0 = solids.indexOf(s);
    const model = s.hash ? models.get(s.hash) : null;
    const parts: [string, THREE.Vector3[], Surface?][] = model
      ? groupFaces(model.faces, s.groups).map((surface, i) => [
          String(i + 1),
          surface.points.map((p) => p.clone().multiplyScalar(s.params.scale!)),
          surface,
        ])
      : polygons(s);
    parts.forEach(([key, pts, surface], idx) => {
      const vertices = surface ? pts : triangles(pts);
      const geo = new THREE.BufferGeometry().setFromPoints(vertices);
      if (s.pixels) {
        const { w, h } = s.params as { w: number; h: number };
        const uv = vertices.flatMap((p) => [p.x / w + 0.5, p.y / h + 0.5]);
        geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      }
      if (surface?.uv.length)
        geo.setAttribute("uv", new THREE.Float32BufferAttribute(surface.uv, 2));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(
        geo,
        faceMaterial(
          s.kind,
          surface?.color ?? (s.floorTone ? floorColor : plaster),
          surface?.texture
        )
      );
      mesh.layers.enable(1);
      mesh.layers.enable(2);
      const line = new THREE.LineSegments(
        new THREE.EdgesGeometry(geo),
        lineMatMain
      );
      line.layers.enable(2);
      s.group.add(mesh, line);
      let area = 0;
      const samples: THREE.Vector3[] = [],
        weights: number[] = [];
      const sampleNormals: THREE.Vector3[] = [];
      for (let i = 0; i < vertices.length; i += 3) {
        const a = vertices[i]!,
          b = vertices[i + 1]!,
          c = vertices[i + 2]!;
        area += triArea(a, b, c);
        const normal = THREE.Triangle.getNormal(a, b, c, new THREE.Vector3());
        sampleTriangle(a, b, c, samples, weights);
        while (sampleNormals.length < samples.length)
          sampleNormals.push(normal);
      }
      const idColor = new THREE.Color().setHSL(
        ((((idx0 * 7 + idx + 1) * 0.6180339) % 1) + 1) % 1,
        0.55,
        0.58
      );
      const face: Face = {
        id: `${s.id}:${idx}`,
        code: single(s.kind) ? s.code : s.code + key,
        shown: single(s.kind)
          ? names.code(s.code)
          : names.faceCode(s.code, key),
        label: single(s.kind)
          ? ""
          : s.kind === "glb"
            ? key
            : names.faceName(key),
        solid: s,
        pts,
        indices: surface?.indices,
        sampleNormals,
        mesh,
        line,
        area,
        samples,
        weights,
        idColor,
        panelMat: new THREE.MeshBasicMaterial({ color: idColor.clone() }),
        hits: [],
      };
      mesh.material.uniforms.uFaceColor!.value.copy(idColor);
      mesh.userData.face = face;
      s.faces.push(face);
    });
    if (s.pixels) refreshScreens();
  }

  const displays = () => solids.filter((s) => s.pixels);
  const outputCount = () => projectors.length + displays().length;
  /** 番号の若い順。プロジェクタの数が変わると、ディスプレイの番号も変わる。 */
  const outputs = (): Output[] => [
    ...projectors,
    ...displays().map((s) => s.screen!),
  ];
  /** ディスプレイの番号・色・解像度が変わっていたら、映す図形を描き直す。 */
  function refreshScreens() {
    displays().forEach((s, i) => {
      const n = projectors.length + i + 1;
      const [width, height] = s.pixels!;
      const old = s.screen;
      if (old?.n === n && old.width === width && old.height === height) return;
      old?.texture.dispose();
      const output = { n, colorVar: outputColor(n), width, height };
      const picture = patternTexture(output);
      const g = picture.getContext("2d");
      if (g) {
        // 縦置きや逆さの取り付けでも、映像の上がどちらかを見分ける。
        const x = picture.width / 2;
        g.beginPath();
        g.moveTo(x, 16);
        g.lineTo(x - 14, 40);
        g.lineTo(x + 14, 40);
        g.fill();
      }
      const texture = new THREE.CanvasTexture(picture);
      texture.colorSpace = THREE.SRGBColorSpace;
      s.screen = { ...output, picture, texture };
      for (const face of s.faces) {
        face.shown = t.displayRow(n);
        const { mesh } = face;
        const { uMap, uScreen, uScreenColor } = mesh.material.uniforms;
        uMap!.value = texture;
        uScreen!.value = true;
        uScreenColor!.value.copy(colorOf(output.colorVar));
      }
      redraw = true;
    });
  }
  /** 編集を始めてから使った出力の識別子。消した機器の Cast の設定を、別の機器に引き継がない。 */
  const issuedOutputs = new Set<string>();
  function nextOutputCode(kind: "PJ" | "DP") {
    for (let i = 1; ; i++) {
      const code = kind + i;
      if (!issuedOutputs.has(code) && !solids.some((s) => s.code === code))
        return code;
    }
  }

  function nextCode() {
    const used = new Set(solids.map((s) => s.code));
    for (let i = 0; ; i++) {
      const code =
        String.fromCharCode(65 + (i % 26)) +
        (i < 26 ? "" : String(Math.floor(i / 26)));
      if (!used.has(code)) return code;
    }
  }
  const placements = new WeakMap<
    THREE.Group,
    { position: THREE.Vector3; rotation: THREE.Euler; added: boolean }
  >();
  /** 「配置を戻す」で戻る所にする。 */
  function remember(group: THREE.Group, added = false) {
    placements.set(group, {
      position: group.position.clone(),
      rotation: group.rotation.clone(),
      added,
    });
  }
  /**
   * 開いた設定に書かれていた向き。度とラジアンの丸めや、注視点からの角度への変換だけで版を
   * 進めないよう、回していない間は書かれていたまま返す。
   */
  const written = new WeakMap<
    THREE.Group,
    { position: THREE.Vector3; rotation: THREE.Euler; rot?: Vec3 }
  >();
  const keepWritten = (group: THREE.Group, rot?: Vec3) =>
    written.set(group, {
      position: group.position.clone(),
      rotation: group.rotation.clone(),
      rot,
    });

  function placeSolid(group: THREE.Group, { pos, rot }: SolidDef) {
    group.position.set(...pos);
    const [rx, ry, rz] = rot ?? [0, 0, 0];
    // 傾けたときも保存した向きと同じ順で読めるよう、回していない物にも順を付ける。
    group.rotation.set(deg(rx), deg(ry), deg(rz), "YXZ");
    keepWritten(group, rot);
  }
  function addSolid(def: SolidDef, added = true, at = solids.length) {
    const s: Solid = {
      id: `s${++seq}`,
      code: def.code,
      name: def.name,
      kind: def.kind,
      hash: def.hash,
      groups: def.groups,
      outline: def.outline,
      room: !!def.room,
      floorTone: !!def.floorTone,
      pixels: def.pixels,
      params: { ...def.params },
      group: new THREE.Group(),
      faces: [],
    };
    placeSolid(s.group, def);
    remember(s.group, added);
    if (def.pixels) issuedOutputs.add(def.code);
    s.group.userData.solid = s;
    scene.add(s.group);
    solids.splice(at, 0, s);
    buildFaces(s);
    faces = solids.flatMap((x) => x.faces);
    return s;
  }

  /* ---------- rooms: faces derived from the corner and the size ---------- */
  const roomSpace = ({ corner, w, d, h }: Room) => ({
    pos: corner.position.toArray() as Vec3,
    w,
    d,
    h,
  });
  const roomKey = (r: Room) => "room:" + r.code;

  function joinFaces(room: Room, faces: RoomDef["faces"]) {
    room.faces.clear();
    for (const side of roomSides) {
      const s = solids.find((x) => x.code === faces[side]);
      if (!s) continue;
      s.owner = room;
      room.faces.set(side, s);
    }
  }

  function addRoom(def: RoomDef, added = true) {
    const { code, w, d, h } = def;
    const corner = new THREE.Group();
    const room: Room = { code, w, d, h, corner, faces: new Map() };
    corner.position.set(...def.pos);
    corner.userData.room = room;
    scene.add(corner);
    remember(corner, added);
    joinFaces(room, def.faces);
    rooms.push(room);
    expanded.add(roomKey(room));
    return room;
  }

  /** 隅と寸法から面を置き直す。ほかの物には触らない。 */
  function layoutRoom(room: Room) {
    for (const [side, s] of room.faces) {
      const { params, pos } = planeOf(roomSpace(room), side);
      s.group.position.set(...pos);
      if (s.params.w === params.w && s.params.h === params.h) continue;
      s.params = params;
      buildFaces(s);
    }
    faces = solids.flatMap((x) => x.faces);
  }

  function dropSolid(s: Solid) {
    disposeFaces(s);
    scene.remove(s.group);
    solids.splice(solids.indexOf(s), 1);
    faces = solids.flatMap((x) => x.faces);
  }

  function toggleRoomFace(room: Room, side: RoomSide, present: boolean) {
    const s = room.faces.get(side);
    if (!present) {
      // 面のない部屋は模型に現れない。すべて外すのは部屋の削除で行う。
      if (!s || room.faces.size === 1) return;
      room.faces.delete(side);
      dropSolid(s);
      return;
    }
    if (s) return;
    if (solids.length >= MAX_SOLIDS) {
      statusEl.textContent = t.tooManyFaces;
      return;
    }
    // 外した面を戻したら並びも元に戻り、版の判定で同じ模型とみなせるようにする。
    const later = roomSides
      .slice(roomSides.indexOf(side))
      .flatMap((x) => room.faces.get(x) ?? []);
    const at = later.length
      ? Math.min(...later.map((x) => solids.indexOf(x)))
      : Math.max(...[...room.faces.values()].map((x) => solids.indexOf(x))) + 1;
    const added = addSolid(
      roomFace({ code: room.code, ...roomSpace(room) }, side),
      true,
      at
    );
    added.owner = room;
    room.faces.set(side, added);
  }

  /* audience marker (the look layer) */
  const seat = new THREE.Group();
  {
    const mat = new THREE.MeshBasicMaterial({ color: colorOf("--rule") });
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.22, 1.2, 16),
      mat
    );
    body.position.y = 0.6;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), mat);
    head.position.y = 1.4;
    seat.add(body, head);
    seat.position.set(...initial.seat);
    remember(seat);
    scene.add(seat);
  }

  /* ---------- reference points: measured on site, never lit ---------- */
  const points: Point[] = [];
  /** 編集を始めてから使った識別子。消した点に入れた距離を、別の点に引き継がない。 */
  const issued = new Set<string>();
  /** 位置の欄に出す値の基準。表示だけに使い、保存しない。null はステージの原点。 */
  let base: Point | null = null;

  function drawPoint(p: Point, selected: boolean) {
    disposeTag(p.tag);
    p.tag = selected
      ? makeTag(names.code(p.code), token("--accent"), token("--on-accent"))
      : makeTag(names.code(p.code), token("--paper"), token("--ink"));
    p.tag.userData.point = p;
    p.tag.userData.selected = selected;
    p.group.add(p.tag);
  }
  function addPoint(def: PointDef, added = true) {
    const p: Point = {
      code: def.code,
      name: def.name,
      group: new THREE.Group(),
      tag: new THREE.Sprite(),
    };
    p.group.position.set(...def.pos);
    p.group.userData.point = p;
    drawPoint(p, false);
    remember(p.group, added);
    scene.add(p.group);
    issued.add(p.code);
    points.push(p);
    return p;
  }
  const pointDef = (p: Point): PointDef => ({
    code: p.code,
    name: p.name,
    pos: p.group.position.toArray(),
  });

  /* ---------- projectors ---------- */
  const projectors: Projector[] = [];

  function patternTexture(p: Output) {
    const edge = (n: number) =>
      Math.max(1, Math.round((512 * n) / Math.max(p.width, p.height)));
    const W = edge(p.width),
      H = edge(p.height),
      // 縦長の画面でも、数字と円がはみ出さない大きさ。
      U = Math.min(H, W * 0.75);
    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const g = cv.getContext("2d");
    if (g) {
      const c = colorOf(p.colorVar);
      const css = (k: number) =>
        `#${c.clone().multiplyScalar(k).getHexString()}`;
      g.fillStyle = css(0.3);
      g.fillRect(0, 0, W, H);
      g.strokeStyle = css(1);
      g.lineWidth = 2;
      const step = Math.max(1, Math.max(W, H) / 16);
      for (let x = step; x < W; x += step) {
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x, H);
        g.stroke();
      }
      for (let y = (H / 2) % step; y < H; y += step) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(W, y);
        g.stroke();
      }
      g.strokeStyle = token("--paper");
      g.lineWidth = 10;
      g.strokeRect(5, 5, W - 10, H - 10);
      g.lineWidth = 4;
      g.beginPath();
      g.arc(W / 2, H / 2, U * 0.28, 0, Math.PI * 2);
      g.stroke();
      g.beginPath();
      g.moveTo(W / 2 - 40, H / 2);
      g.lineTo(W / 2 + 40, H / 2);
      g.moveTo(W / 2, H / 2 - 40);
      g.lineTo(W / 2, H / 2 + 40);
      g.stroke();
      g.fillStyle = token("--paper");
      g.font = `700 ${Math.round(U * 0.26)}px system-ui, sans-serif`;
      g.textAlign = "left";
      g.textBaseline = "top";
      g.fillText(String(p.n), 40, 30);
      g.font = `600 ${Math.round(U * 0.06)}px system-ui, sans-serif`;
      g.textBaseline = "bottom";
      g.fillText(`${t.output(p.n)} · ${p.width}×${p.height}`, 40, H - 30);
    }
    return cv;
  }

  function numberSprite(n: number, colorVar: string) {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 64;
    const g = cv.getContext("2d");
    if (g) {
      g.fillStyle = token(colorVar);
      g.fillRect(8, 8, 48, 48);
      g.fillStyle = token("--ink");
      g.font = "700 38px system-ui, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(String(n), 32, 34);
    }
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: new THREE.CanvasTexture(cv),
        depthTest: false,
      })
    );
    s.scale.set(0.22, 0.22, 1);
    s.renderOrder = 10;
    return s;
  }

  function makeTargets(p: Projector) {
    p.pattern = patternTexture(p);
    const g = sheet.getContext("2d");
    if (!g) return;
    const i = p.n - 1;
    g.drawImage(
      p.pattern,
      (i % 4) * tile,
      (3 - Math.floor(i / 4)) * tile,
      tile,
      tile
    );
    patterns.needsUpdate = true;
  }

  function aimProjector(
    group: THREE.Group,
    { pos, target, rot }: ProjectorDef
  ) {
    group.position.set(...pos);
    if (rot) group.rotation.set(deg(rot[0]), deg(rot[1]), deg(rot[2]), "YXZ");
    else {
      const dir = new THREE.Vector3(...target).sub(group.position);
      group.rotation.set(
        Math.atan2(dir.y, Math.hypot(dir.x, dir.z)),
        Math.atan2(-dir.x, -dir.z),
        0,
        "YXZ"
      );
    }
    keepWritten(group, rot);
  }

  function addProjector(def: ProjectorDef, added = true) {
    const n = projectors.length + 1;
    const colorVar = outputColor(n);
    const code = projectorCode(def, projectors.length);
    issuedOutputs.add(code);
    const color = colorOf(colorVar);
    const p: Projector = {
      code,
      target: def.target,
      id: `p${n}`,
      n,
      colorVar,
      width: def.width,
      height: def.height,
      throwRatio: def.throwRatio,
      shiftV: def.shiftV ?? 0,
      mount: def.mount,
      rough: !!def.rough,
      cam: new THREE.PerspectiveCamera(30, def.width / def.height, NEAR, FAR),
      group: new THREE.Group(),
      pickables: [],
      beam: new THREE.LineSegments(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 })
      ),
      frame: new THREE.LineLoop(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 })
      ),
      pattern: document.createElement("canvas"),
      faceCount: 0,
      partialCount: 0,
    };
    p.cam.layers.set(1);
    aimProjector(p.group, def);
    remember(p.group, added);
    const bodyGeo = new THREE.BoxGeometry(0.34, 0.12, 0.28);
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshBasicMaterial({ color: colorOf("--surface") })
    );
    body.position.z = 0.1;
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(bodyGeo),
      new THREE.LineBasicMaterial({ color })
    );
    edges.position.copy(body.position);
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, 0.05, 20),
      new THREE.MeshBasicMaterial({ color })
    );
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0.08, 0, -0.04);
    const sprite = numberSprite(n, colorVar);
    sprite.position.set(0, 0.2, 0.1);
    body.userData.projector = p;
    lens.userData.projector = p;
    p.group.userData.projector = p;
    p.group.add(body, edges, lens, sprite);
    p.pickables = [body, lens];
    scene.add(p.group, p.beam, p.frame);
    makeTargets(p);
    projectors.push(p);
    return p;
  }

  function disposeObject(o: THREE.Object3D) {
    o.traverse((x) => {
      const m = x as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((y) => y.dispose());
      else mat?.dispose();
    });
  }

  function updateCamera(p: Projector) {
    const c = p.cam;
    c.aspect = p.width / p.height;
    const halfW = 1 / (2 * p.throwRatio);
    c.fov = toDeg(2 * Math.atan(halfW / c.aspect));
    c.position.copy(p.group.position);
    c.quaternion.copy(p.group.quaternion);
    c.updateProjectionMatrix();
    c.projectionMatrix.elements[9] = 2 * p.shiftV;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    c.updateMatrixWorld(true);
  }

  for (const def of initial.solids) addSolid(def, false);
  for (const def of initial.rooms) addRoom(def, false);
  for (const def of initial.projectors) addProjector(def, false);
  for (const def of initial.points ?? []) addPoint(def, false);

  /* ---------- beams: end on the surfaces they hit ---------- */
  const ray = new THREE.Raycaster();
  ray.layers.set(1);
  const faceMeshes = () => faces.map((f) => f.mesh);

  function updateBeam(p: Projector) {
    updateCamera(p);
    const meshes = faceMeshes();
    const o = p.cam.position;
    // Raycaster は材質の side を見るので、線を引く間だけ光を遮る向きにする。
    for (const m of meshes) m.material.side = castingSide(m);
    const hit = (x: number, y: number) => {
      const from = new THREE.Vector3(x, y, -1).unproject(p.cam);
      const d = from.clone().sub(o).normalize();
      ray.set(from, d);
      ray.far = 30;
      const h = ray.intersectObjects(meshes, false)[0];
      return h ? h.point.clone() : o.clone().addScaledVector(d, 6);
    };
    const pts: THREE.Vector3[] = [];
    for (const [x, y] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const)
      pts.push(o.clone(), hit(x, y));
    p.beam.geometry.dispose();
    p.beam.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    const loop: THREE.Vector3[] = [];
    const N = 24;
    const edge = (x0: number, y0: number, x1: number, y1: number) => {
      for (let i = 0; i < N; i++)
        loop.push(hit(x0 + ((x1 - x0) * i) / N, y0 + ((y1 - y0) * i) / N));
    };
    edge(-1, -1, 1, -1);
    edge(1, -1, 1, 1);
    edge(1, 1, -1, 1);
    edge(-1, 1, -1, -1);
    for (const m of meshes) m.material.side = THREE.FrontSide;
    for (const q of loop)
      q.add(
        new THREE.Vector3().subVectors(o, q).normalize().multiplyScalar(0.01)
      );
    p.frame.geometry.dispose();
    p.frame.geometry = new THREE.BufferGeometry().setFromPoints(loop);
  }

  /* ---------- coverage: area weighted, on the CPU ---------- */
  function computeCoverage() {
    fitGrid();
    scene.updateMatrixWorld(true);
    const blocked = blockers(faceMeshes());
    const L = new THREE.Vector3(),
      start = new THREE.Vector3(),
      ndc = new THREE.Vector3(),
      local = new THREE.Vector3(),
      nW = new THREE.Vector3();
    const pms = projectors.map((p) => {
      updateCamera(p);
      p.faceCount = 0;
      p.partialCount = 0;
      return new THREE.Matrix4().multiplyMatrices(
        p.cam.projectionMatrix,
        p.cam.matrixWorldInverse
      );
    });
    for (const f of faces) {
      const m = f.mesh.matrixWorld;

      const world = f.samples.map((s) => s.clone().applyMatrix4(m));
      f.hits = projectors.map((p, pi) => {
        const o = p.cam.position;
        const halfW = 1 / (2 * p.throwRatio);
        const pm = pms[pi]!;
        let w = 0,
          ppm = 0,
          cx = 0,
          cy = 0;
        world.forEach((s, k) => {
          L.subVectors(o, s);
          const dist = L.length();
          L.divideScalar(dist);
          nW.copy(f.sampleNormals[k]!).transformDirection(m);
          const facing = nW.dot(L);
          if (facing <= 0.02) return;
          local.copy(s).applyMatrix4(p.cam.matrixWorldInverse);
          if (local.z >= 0) return;
          ndc.copy(s).applyMatrix4(pm);
          if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) return;
          if (Math.abs(ndc.z) > 1) return;
          // 影の深度と同じく NEAR から先だけを見る。天井の高さに吊った
          // プロジェクタの光を、その天井の面で止めない。
          start.lerpVectors(o, s, NEAR / -local.z);
          if (blocked(start, s)) return;
          const wk = f.weights[k] ?? 0;
          w += wk;
          ppm += (wk * p.width * facing) / (2 * dist * halfW);
          cx += wk * ndc.x;
          cy += wk * ndc.y;
        });
        const hit: Hit = {
          area: w,
          frac: w / f.area,
          ppm: w ? ppm / w : 0,
          cx: w ? cx / w : 0,
          cy: w ? cy / w : 0,
        };
        if (lit(hit)) {
          p.faceCount++;
          if (hit.frac < 0.97) p.partialCount++;
        }
        return hit;
      });
    }
  }

  /* ---------- state ---------- */
  let sel: Selection = null;
  const dirty = { projection: false, look: false, details: false };
  let version = initialVersion;
  let savedScene = snapshot();
  let panelProjector = 0;
  let viewName = "all";

  /* ---------- gizmo ---------- */
  const gm = part("gizmo-modes");
  const frameSelection = part<HTMLButtonElement>("frame-selection");
  type Tool = "select" | "translate" | "rotate";
  let tool: Tool = "translate";
  const resetPlacement = part<HTMLButtonElement>("reset-placement");
  const gizmo = canvas ? new TransformControls(camera, canvas) : null;
  const gizmoHelper = gizmo?.getHelper() ?? null;
  if (gizmo && gizmoHelper) {
    scene.add(gizmoHelper);
    gizmo.addEventListener("change", invalidate);
    gizmo.setSize(0.8);
    gizmo.addEventListener("dragging-changed", (e) => {
      if (orbit) orbit.enabled = !e.value;
      if (e.value) return;
      scheduleCoverage(0);
      noteLater();
    });
    gizmo.addEventListener("objectChange", () => {
      const t = gizmo.object;
      if (!t) return;
      if (t === seat) {
        markDirty("look");
        renderInspectorValues();
        return;
      }
      if (t.userData.point) return pointChanged();
      if (
        (t.userData.solid || t.userData.room) &&
        gizmo.getMode() === "translate"
      )
        t.position.y = Math.max(t.position.y, 0);
      if (t.userData.room) layoutRoom(t.userData.room as Room);
      if (t.userData.projector) updateBeam(t.userData.projector as Projector);
      markDirty("projection");
      scheduleCoverage(120);
      renderInspectorValues();
    });
  }

  function setTool(next: Tool) {
    if (gizmo?.dragging) return;
    tool = next;
    renderTools();
  }

  function renderTools() {
    const group = selectedGroup();
    const active =
      !group || !gizmo || picking
        ? "select"
        : !turns(group) && tool === "rotate"
          ? "translate"
          : tool;
    gizmo?.detach();
    if (gizmo && group && active !== "select") {
      gizmo.attach(group);
      gizmo.setMode(active);
      gizmo.showX = gizmo.showZ = !(
        active === "rotate" && group.userData.solid
      );
    }
    gm.querySelectorAll<HTMLButtonElement>("[data-gizmo]").forEach((b) => {
      const mode = b.dataset.gizmo;
      b.disabled =
        !gizmo ||
        (mode !== "select" && !group) ||
        (mode === "rotate" && !!group && !turns(group));
      b.setAttribute("aria-pressed", String(mode === active));
    });
    frameSelection.disabled = !sel || !orbit;
    resetPlacement.hidden = !group;
    updatePlacementButton();

    const name =
      sel?.type === "solid"
        ? titleOf(sel.solid)
        : sel?.type === "room"
          ? names.code(sel.room.code)
          : sel?.type === "projector"
            ? `PJ ${sel.projector.n}`
            : sel?.type === "seat"
              ? t.seat
              : sel?.type === "face"
                ? `${sel.face.shown} ${sel.face.label}`
                : sel?.type === "point"
                  ? titleOf(sel.point)
                  : t.select;
    const label = part("placement-name");
    label.textContent = label.title = name;
    part("tool-hint").textContent = !sel
      ? t.hintOrbit
      : picking
        ? t.hintPick
        : active === "translate"
          ? t.hintMove
          : active === "rotate"
            ? t.hintRotate
            : t.select;
  }

  /** 客席・部屋・基準点は向きを持たない。 */
  const turns = (group: THREE.Group) =>
    group !== seat && !group.userData.room && !group.userData.point;

  /* ---------- picking a corner or a place on the model ---------- */
  /** 選択の代わりに、模型の角や面の位置を受け取る。solid があればその面だけを見る。 */
  let picking: {
    solid?: Solid;
    button: string;
    done: (at: THREE.Vector3, name: string) => void;
  } | null = null;
  function setPicking(next: typeof picking) {
    picking = next && picking?.button === next.button ? null : next;
    if (canvas) canvas.style.cursor = picking ? "crosshair" : "";
    for (const key of [
      "data-pick-spot",
      "data-pick-point",
      "data-pick-mark",
      "data-pick-corner",
      "data-pick-match",
    ])
      root
        .querySelector(`[${key}]`)
        ?.setAttribute("aria-pressed", String(picking?.button === key));
    renderTools();
  }
  /**
   * 角、辺の中点、辺の上の順に、近くを押したらそこへ合わせる。目で狙った 1 点より、
   * 実物と照らせる所を優先する。
   */
  function snap(f: Face, at: THREE.Vector3, r: DOMRect) {
    const onScreen = (v: THREE.Vector3) => {
      const q = v.clone().project(camera);
      return new THREE.Vector2((q.x * r.width) / 2, (q.y * r.height) / 2);
    };
    const here = onScreen(at);
    const nearest = (places: THREE.Vector3[], reach: number) => {
      let best: THREE.Vector3 | null = null;
      for (const place of places) {
        const d = onScreen(place).distanceTo(here);
        if (d < reach) [best, reach] = [place, d];
      }
      return best;
    };
    const world = (p: THREE.Vector3) =>
      p.clone().applyMatrix4(f.mesh.matrixWorld);
    // GLB の面は三角形の集まりなので、辺は面の輪郭の線から取る。
    const outline = f.line.geometry.getAttribute("position");
    const edges = Array.from({ length: outline.count / 2 }, (_, i) => {
      const end = (k: number) =>
        world(new THREE.Vector3().fromBufferAttribute(outline, k));
      return new THREE.Line3(end(i * 2), end(i * 2 + 1));
    });
    const spots: [string, THREE.Vector3 | null][] = [
      [t.pickedCorner, nearest(f.pts.map(world), 14)],
      [
        t.pickedMiddle,
        nearest(
          edges.map((e) => e.getCenter(new THREE.Vector3())),
          14
        ),
      ],
      [
        t.pickedEdge,
        nearest(
          edges.map((e) =>
            e.closestPointToPoint(at, true, new THREE.Vector3())
          ),
          8
        ),
      ],
    ];
    const [name, place] = spots.find(([, p]) => p) ?? [t.pickedFace, at];
    return { place: place!, name: name! };
  }

  function selectedGroup() {
    if (sel?.type === "solid") return sel.solid.group;
    if (sel?.type === "room") return sel.room.corner;
    if (sel?.type === "projector") return sel.projector.group;
    if (sel?.type === "point") return sel.point.group;
    if (sel?.type === "seat") return seat;
    return null;
  }

  function updatePlacementButton() {
    const group = selectedGroup();
    if (!group) return;
    const saved = placements.get(group)!;
    resetPlacement.disabled =
      group.position.equals(saved.position) &&
      group.rotation.equals(saved.rotation);
    resetPlacement.title = saved.added
      ? t.resetToAdded
      : version
        ? t.resetToSaved
        : t.resetToFirst;
  }

  on(resetPlacement, "click", () => {
    const group = selectedGroup();
    if (!group || gizmo?.dragging) return;
    const saved = placements.get(group)!;
    group.position.copy(saved.position);
    group.rotation.copy(saved.rotation);
    const room = group.userData.room as Room | undefined;
    if (room) {
      layoutRoom(room);
      roomChanged();
      return;
    }
    renderInspectorValues();
    if (group === seat || group.userData.point) {
      markDirty("look", lookChanged(snapshot()));
    } else {
      // 他の物やレンズの変更は残る。版を進めるかは保存側と同じ基準で判断する。
      markDirty("projection", changes(savedScene, snapshot()).projection);
      scheduleCoverage(0);
    }
  });

  /** 2: 選んだ面そのもの、1: 選んだ立体や部屋の面 */
  function selectedLevel(f: Face) {
    if (sel?.type === "face") return sel.face === f ? 2 : 0;
    if (sel?.type === "solid") return sel.solid === f.solid ? 1 : 0;
    if (sel?.type === "room") return sel.room === f.solid.owner ? 1 : 0;
    return 0;
  }

  function highlight() {
    for (const f of faces) {
      const s = selectedLevel(f);
      f.mesh.material.uniforms.uSel!.value = s;
      f.line.material = s === 2 ? lineMatSel : lineMatMain;
      f.line.renderOrder = s === 2 ? 5 : 0;
    }
    for (const p of points) {
      const selected = sel?.type === "point" && sel.point === p;
      if (p.tag.userData.selected !== selected) drawPoint(p, selected);
    }
  }

  function select(next: Selection) {
    redraw = true;
    sel = next;
    if (sel) building = false;
    highlight();
    setPicking(null);
    if (sel?.type === "projector")
      panelProjector = projectors.indexOf(sel.projector);
    if (sel?.type === "solid" && sel.solid.pixels)
      panelProjector = projectors.length + displays().indexOf(sel.solid);
    if (sel?.type === "face") {
      let best = -1,
        bw = 0;
      sel.face.hits.forEach((h, i) => {
        if (h.frac > bw) {
          bw = h.frac;
          best = i;
        }
      });
      if (best >= 0) panelProjector = best;
    }
    if (sel?.type === "face") {
      const { owner, code } = sel.face.solid;
      expanded.add(owner ? roomKey(owner) : code);
    }
    renderTree();
    const selected = treeEl.querySelector<HTMLElement>(
      '.se-row[aria-pressed="true"]'
    );
    const section = selected?.closest("details");
    if (section) section.open = true;
    // 模型からの選択でも一覧の中だけを巻く。狭い幅でページ全体を動かさない。
    if (selected) {
      const row = selected.getBoundingClientRect();
      const box = treeEl.getBoundingClientRect();
      if (row.top < box.top) treeEl.scrollTop += row.top - box.top;
      if (row.bottom > box.bottom) treeEl.scrollTop += row.bottom - box.bottom;
    }
    part("inspector").scrollTop = 0;
    renderInspector();
    measure.show(measured());
    align.show(alignable());
    builder.show(building);
    calibration.show(
      sel?.type === "projector" ? targetOf(sel.projector) : null
    );
    renderPanelChrome();
  }

  /** 何も選ばずに「採寸から作る」の欄を出しているか。ほかの物を選ぶと閉じる。 */
  let building = false;
  function setBuilding(next: boolean) {
    building = next;
    select(null);
  }

  /** 距離から位置を求められる物と、その物の上で測れる所。 */
  function measured(): Subject | null {
    const one = (name: string) => [
      { key: "origin", name, pos: [0, 0, 0] as Vec3 },
    ];
    const group = selectedGroup();
    if (!group || !sel) return null;
    if (sel.type === "solid")
      return { group, spots: spotsOf(sel.solid), picks: true };
    if (sel.type === "projector")
      return { group, spots: one(t.lensCenter), picks: false };
    if (sel.type === "room")
      return { group, spots: one(t.roomCorner), picks: false };
    if (sel.type === "point")
      return { group, spots: one(t.thisPoint), picks: false };
    return null;
  }
  /** 向きも変えられるのは独立した立体だけ。部屋の面は軸に平行なまま持つ (ADR 1124)。 */
  const alignable = () => (sel?.type === "solid" ? measured() : null);
  const measure = mountMeasure(part("measure"), {
    scene,
    token,
    invalidate,
    points: () =>
      points
        .filter((p) => sel?.type !== "point" || sel.point !== p)
        .map(pointDef),
    pick: canvas
      ? () =>
          setPicking({
            solid: sel?.type === "solid" ? sel.solid : undefined,
            button: "data-pick-spot",
            done: (at) => {
              setPicking(null);
              measure.pickSpot(at);
            },
          })
      : null,
    place({ group }, from, to) {
      // 計算の端数で、同じ所に置き直しただけの模型を別の版にしない。
      const tidy = (n: number) => Math.round(n * 1e6) / 1e6;
      group.position.set(
        tidy(group.position.x + to[0] - from[0]),
        tidy(group.position.y + to[1] - from[1]),
        tidy(group.position.z + to[2] - from[2])
      );
      moved(group);
    },
  });

  const align = mountAlign(part("align"), {
    scene,
    token,
    invalidate,
    points: () => points.map(pointDef),
    pick: canvas
      ? () =>
          setPicking({
            solid: sel?.type === "solid" ? sel.solid : undefined,
            button: "data-pick-mark",
            done: (at, name) => {
              setPicking(null);
              align.pickMark(at, name);
            },
          })
      : null,
    stop() {
      if (picking?.button === "data-pick-mark") setPicking(null);
    },
    place({ group }, { pos, rot }) {
      group.position.set(...pos);
      group.rotation.set(...rot, "YXZ");
      moved(group);
    },
  });

  const builder = mountBuild(part("build"), {
    scene,
    token,
    invalidate,
    points: () => points.map(pointDef),
    room: () => MAX_SOLIDS - solids.length,
    pick: canvas
      ? () =>
          setPicking({
            button: "data-pick-corner",
            done: (at) => {
              setPicking(null);
              builder.pickCorner(at);
            },
          })
      : null,
    stop() {
      if (picking?.button === "data-pick-corner") setPicking(null);
    },
    close: () => setBuilding(false),
    create(defs) {
      const [first] = defs.map((def) => addSolid({ ...def, code: nextCode() }));
      added(first!);
    },
  });

  const calibration = mountCalibrate(part("calibrate"), {
    scene,
    token,
    invalidate,
    points: () => points.map(pointDef),
    edges: () =>
      faces.flatMap((f) => {
        f.solid.group.updateWorldMatrix(true, true);
        const at = f.line.geometry.getAttribute("position");
        const end = (i: number) =>
          new THREE.Vector3()
            .fromBufferAttribute(at, i)
            .applyMatrix4(f.line.matrixWorld)
            .toArray();
        return Array.from({ length: at.count / 2 }, (_, i): [Vec3, Vec3] => [
          end(i * 2),
          end(i * 2 + 1),
        ]);
      }),
    pick: canvas
      ? () =>
          setPicking({
            button: "data-pick-match",
            done: (at) => {
              setPicking(null);
              calibration.pickMatch(at);
            },
          })
      : null,
    stop() {
      if (picking?.button === "data-pick-match") setPicking(null);
    },
    apply({ key }, { pos, rot, throwRatio, shiftV, rough }) {
      const p = key as Projector;
      p.rough = !!rough;
      p.group.position.set(...pos);
      p.group.rotation.set(...rot, "YXZ");
      p.throwRatio = throwRatio;
      p.shiftV = shiftV;
      renderInspector();
      moved(p.group);
      updateBeam(p);
    },
  });
  const targetOf = (p: Projector): Target => ({
    key: p,
    number: p.n,
    optics: () => ({
      pos: p.group.position.toArray(),
      rot: [p.group.rotation.x, p.group.rotation.y, p.group.rotation.z],
      throwRatio: p.throwRatio,
      shiftV: p.shiftV,
      width: p.width,
      height: p.height,
      rough: p.rough,
    }),
  });

  /** 立体を足した後の計算と、最初の 1 つの選択。 */
  function added(first: Solid) {
    markDirty("projection");
    computeCoverage();
    projectors.forEach(updateBeam);
    select({ type: "solid", solid: first });
  }

  /** 位置を決め直した後の、物の種類ごとの後始末。 */
  function moved(group: THREE.Group) {
    if (group.userData.point) return pointChanged();
    if (group.userData.room) {
      layoutRoom(group.userData.room as Room);
      return roomChanged();
    }
    renderInspectorValues();
    const next = snapshot();
    dirty.look = lookChanged(next);
    markDirty("projection", changes(savedScene, next).projection);
    scheduleCoverage(0);
  }

  /** 基準点は投影に影響しない。置いた物も、版も動かさない。 */
  function pointChanged() {
    markDirty("look", lookChanged(snapshot()));
    renderInspectorValues();
  }

  /* picking */
  const pickRay = new THREE.Raycaster();
  const down = new THREE.Vector2();
  if (canvas) {
    on(canvas, "pointerdown", (e) => down.set(e.clientX, e.clientY));
    on(canvas, "pointerup", (e) => {
      if (
        e.button !== 0 ||
        Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4
      )
        return;
      if (gizmo && (gizmo.dragging || gizmo.axis)) return;
      const r = canvas.getBoundingClientRect();
      pickRay.setFromCamera(
        new THREE.Vector2(
          ((e.clientX - r.left) / r.width) * 2 - 1,
          -((e.clientY - r.top) / r.height) * 2 + 1
        ),
        camera
      );
      if (picking) {
        const target = picking.solid?.faces ?? faces;
        const at = pickRay.intersectObjects(
          target.map((f) => f.mesh),
          false
        )[0];
        if (at) {
          const { place, name } = snap(
            at.object.userData.face as Face,
            at.point,
            r
          );
          picking.done(place, name);
        }
        return;
      }
      // 名札は壁の裏でも見えているので、手前の面より先に選ぶ。
      const tag = pickRay.intersectObjects(
        points.map((p) => p.tag),
        false
      )[0];
      if (tag)
        return select({
          type: "point",
          point: tag.object.userData.point as Point,
        });
      const h = pickRay.intersectObjects(
        [
          ...projectors.flatMap((p) => p.pickables),
          ...seat.children,
          ...faceMeshes(),
        ],
        false
      )[0];
      if (!h) return building ? undefined : select(null);
      const o = h.object;
      if (o.userData.projector)
        return select({
          type: "projector",
          projector: o.userData.projector as Projector,
        });
      if (seat.children.includes(o)) return select({ type: "seat" });
      const f = o.userData.face as Face;
      if (f.solid.owner) return select({ type: "face", face: f });
      const same =
        sel &&
        ((sel.type === "solid" && sel.solid === f.solid) ||
          (sel.type === "face" && sel.face.solid === f.solid));
      select(
        same ? { type: "face", face: f } : { type: "solid", solid: f.solid }
      );
    });
  }

  on(root, "keydown", (e) => {
    if (!viewport.clientWidth) return;
    const way = mappingHistory(e);
    if (way) {
      e.preventDefault();
      travel(way);
      return;
    }
    const t = e.target as HTMLElement;
    if (
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.isComposing ||
      t.closest("input, select, textarea, .menu-host")
    )
      return;
    if (e.key === "Escape" && picking) {
      setPicking(null);
      return;
    }
    if (e.key === "Escape" && (sel || building)) {
      setBuilding(false);
      return;
    }
    const key = e.key.toLowerCase();
    if (key === "f" && !frameSelection.disabled) setView("focus");
    if (key === "w" && selectedGroup()) setTool("translate");
    const group = selectedGroup();
    if (key === "e" && group && turns(group)) setTool("rotate");
    if ((e.key === "Delete" || e.key === "Backspace") && sel) {
      if (sel.type === "solid") removeSolid(sel.solid);
      else if (sel.type === "room") removeRoom(sel.room);
      else if (sel.type === "point") removePoint(sel.point);
      else if (sel.type === "projector" && outputCount() > 1)
        removeProjector(sel.projector);
      else return;
      e.preventDefault();
    }
  });

  function removeSolid(s: Solid) {
    if (s.pixels) {
      if (outputCount() === 1) {
        statusEl.textContent = t.lastOutput;
        return;
      }
      panelProjector = 0;
    }
    dropSolid(s);
    markDirty("projection");
    select(null);
    scheduleCoverage(0);
  }

  function removeRoom(room: Room) {
    for (const s of room.faces.values()) dropSolid(s);
    scene.remove(room.corner);
    rooms.splice(rooms.indexOf(room), 1);
    expanded.delete(roomKey(room));
    select(null);
    roomChanged();
  }

  function removePoint(p: Point) {
    disposeTag(p.tag);
    scene.remove(p.group);
    points.splice(points.indexOf(p), 1);
    if (base === p) base = null;
    select(null);
    pointChanged();
  }

  /** 客席・基準点・立体の名前・仮の置き方の印と、面に表れない部屋の寸法 */
  function lookChanged(next: StageScene) {
    const look = (x: StageScene) =>
      JSON.stringify([
        x.seat,
        x.rooms,
        x.points,
        x.solids.map((s) => s.name),
        x.projectors.map((p) => !!p.rough),
      ]);
    return look(savedScene) !== look(next);
  }

  /** 部屋の変更は、面が変わったときだけ版を進める (床だけの部屋の高さなど)。 */
  function roomChanged() {
    const next = snapshot();
    markDirty("look", lookChanged(next));
    markDirty("projection", changes(savedScene, next).projection);
    highlight();
    renderInspectorValues();
    // 視点を動かしていなければ、変えた大きさに合わせて見渡せる所へ引き直す。
    if (viewName === "all" || viewName === "top") setView(viewName);
    scheduleCoverage(0);
  }

  function discardProjector({ group, beam, frame }: Projector) {
    scene.remove(group, beam, frame);
    for (const o of [group, beam, frame]) disposeObject(o);
  }

  function removeProjector(p: Projector) {
    discardProjector(p);
    const removed = projectors.indexOf(p);
    projectors.splice(removed, 1);
    // 一覧は再計算を待たずに描き直す。割合も消した出力の分だけ詰める。
    for (const f of faces) f.hits.splice(removed, 1);
    projectors.forEach((other, i) => {
      if (other.n === i + 1) return;
      other.n = i + 1;
      const sprite = other.group.children.find(
        (x) => x instanceof THREE.Sprite
      );
      if (sprite instanceof THREE.Sprite) {
        const next = numberSprite(other.n, other.colorVar);
        next.position.copy(sprite.position);
        other.group.remove(sprite);
        sprite.material.map?.dispose();
        sprite.material.dispose();
        other.group.add(next);
      }
      other.id = "p" + other.n;
      makeTargets(other);
    });
    if (viewName.startsWith("p")) setView("all");
    panelProjector = 0;
    markDirty("projection");
    select(null);
    scheduleCoverage(0);
  }

  /* ---------- undo and redo ---------- */
  const history = new History(snapshot());
  const undoButton = part<HTMLButtonElement>("undo");
  const redoButton = part<HTMLButtonElement>("redo");
  let noting = 0;
  /** 1 つの操作の中の変更がすべて済んでから、まとめて 1 回と数える。 */
  function noteLater() {
    window.clearTimeout(noting);
    noting = window.setTimeout(note);
  }
  function note() {
    window.clearTimeout(noting);
    // 引いている間は覚えず、離したときに 1 回で覚える。
    if (gizmo?.dragging) return;
    if (history.note(snapshot())) renderHistory();
  }
  function renderHistory() {
    undoButton.disabled = !history.canUndo;
    redoButton.disabled = !history.canRedo;
  }
  function travel(way: "undo" | "redo") {
    if (gizmo?.dragging) return;
    note();
    const next = history[way]();
    if (next) restore(next);
    renderHistory();
  }
  on(undoButton, "click", () => travel("undo"));
  on(redoButton, "click", () => travel("redo"));

  /** 識別子で引けるようにして、並びを空にする。 */
  function takeAll<T extends { code: string }>(list: T[]) {
    return new Map(list.splice(0).map((x) => [x.code, x]));
  }

  /**
   * 模型を `next` の形にする。残る物は作り直さず、測っている途中の値と見る向きを保つ。
   */
  function restore(next: StageScene) {
    const chosen = sel;
    const code = codeOf(chosen);
    gizmo?.detach();

    const form = (def: SolidDef) =>
      JSON.stringify({ ...def, pos: null, rot: null });
    const forms = new Map(snapshot().solids.map((d) => [d.code, form(d)]));
    for (const s of [...solids]) {
      const def = next.solids.find((x) => x.code === s.code);
      if (!def || form(def) !== forms.get(s.code)) dropSolid(s);
    }
    const keptSolids = takeAll(solids);
    for (const def of next.solids) {
      const s = keptSolids.get(def.code);
      if (!s) {
        addSolid(def, false);
        continue;
      }
      s.owner = undefined;
      placeSolid(s.group, def);
      solids.push(s);
    }
    faces = solids.flatMap((x) => x.faces);

    const keptRooms = takeAll(rooms);
    for (const def of next.rooms ?? []) {
      const room = keptRooms.get(def.code);
      if (!room) {
        addRoom(def, false);
        continue;
      }
      keptRooms.delete(def.code);
      const { w, d, h } = def;
      Object.assign(room, { w, d, h });
      room.corner.position.set(...def.pos);
      joinFaces(room, def.faces);
      rooms.push(room);
    }
    for (const room of keptRooms.values()) {
      scene.remove(room.corner);
      expanded.delete(roomKey(room));
    }

    // 番号と色は並び順で決まるので、台数や順が変わるときは作り直す。
    const same =
      projectors.length === next.projectors.length &&
      projectors.every((p, i) => p.code === next.projectors[i]!.code);
    if (!same) {
      projectors.splice(0).forEach(discardProjector);
      for (const def of next.projectors) addProjector(def, false);
    } else
      next.projectors.forEach((def, i) => {
        const p = projectors[i]!;
        const { target, width, height, throwRatio, mount } = def;
        const resized = p.width !== width || p.height !== height;
        Object.assign(p, { target, width, height, throwRatio, mount });
        p.shiftV = def.shiftV ?? 0;
        p.rough = !!def.rough;
        aimProjector(p.group, def);
        if (resized) makeTargets(p);
      });

    const keptPoints = takeAll(points);
    for (const def of next.points ?? []) {
      const p = keptPoints.get(def.code);
      if (!p) {
        addPoint(def, false);
        continue;
      }
      keptPoints.delete(def.code);
      p.name = def.name;
      p.group.position.set(...def.pos);
      points.push(p);
    }
    for (const p of keptPoints.values()) {
      disposeTag(p.tag);
      scene.remove(p.group);
    }
    if (base && !points.includes(base)) base = null;
    seat.position.set(...next.seat);

    panelProjector = Math.min(panelProjector, Math.max(outputCount() - 1, 0));
    computeCoverage();
    projectors.forEach(updateBeam);
    if (viewName.startsWith("p") && !projectors[Number(viewName.slice(1))])
      setView("all");
    select(chosen && find(chosen.type, code));
    const now = snapshot();
    dirty.look = lookChanged(now);
    markDirty("projection", changes(savedScene, now).projection);
  }

  const codeOf = (x: Selection) =>
    !x || x.type === "seat"
      ? ""
      : x.type === "solid"
        ? x.solid.code
        : x.type === "room"
          ? x.room.code
          : x.type === "face"
            ? x.face.code
            : x.type === "projector"
              ? x.projector.code
              : x.point.code;

  function find(type: NonNullable<Selection>["type"], code: string): Selection {
    const by = <T extends { code: string }>(list: T[]) =>
      list.find((x) => x.code === code);
    if (type === "seat") return { type };
    if (type === "solid") {
      const solid = by(solids);
      return solid ? { type, solid } : null;
    }
    if (type === "room") {
      const room = by(rooms);
      return room ? { type, room } : null;
    }
    if (type === "face") {
      const face = by(faces);
      return face ? { type, face } : null;
    }
    if (type === "projector") {
      const projector = by(projectors);
      return projector ? { type, projector } : null;
    }
    const point = by(points);
    return point ? { type, point } : null;
  }

  /* ---------- status and save ---------- */
  function markDirty(kind: "projection" | "look", changed = true) {
    redraw = true;
    if (kind === "projection") {
      shadows = true;
      panel = true;
    }
    dirty[kind] = changed;
    noteLater();
    updatePlacementButton();
    measure.refresh();
    align.refresh();
    builder.refresh();
    calibration.refresh();
    renderStatus();
  }
  function renderStatus() {
    if (!version) {
      statusEl.textContent = t.unsavedNew;
    } else if (dirty.projection) {
      statusEl.textContent = t.unsavedNext(version + 1);
    } else if (dirty.look || dirty.details) {
      statusEl.textContent = t.unsavedSame(version);
    } else {
      statusEl.textContent = t.saved(version);
    }
    statusEl.dataset.dirty = dirty.projection
      ? "projection"
      : dirty.look
        ? "look"
        : dirty.details
          ? "details"
          : "";
  }
  function snapshot(): StageScene {
    const rot = (g: THREE.Group): Vec3 | undefined => {
      const kept = written.get(g);
      // 注視点だけで向きを決めたプロジェクタは、動かすと同じ注視点から同じ向きにならない。
      const aimed =
        g.userData.projector &&
        !kept?.rot &&
        !kept?.position.equals(g.position);
      if (kept?.rotation.equals(g.rotation) && !aimed) return kept.rot;
      return [toDeg(g.rotation.x), toDeg(g.rotation.y), toDeg(g.rotation.z)];
    };
    return {
      seat: seat.position.toArray(),
      solids: solids.map((s) => ({
        code: s.code,
        name: s.name,
        kind: s.kind,
        params: { ...s.params },
        outline: s.outline,
        pos: s.group.position.toArray(),
        rot: rot(s.group),
        floorTone: s.floorTone,
        room: s.room,
        hash: s.hash,
        groups: s.groups,
        pixels: s.pixels,
      })),
      rooms: rooms.map((r) => ({
        code: r.code,
        ...roomSpace(r),
        faces: Object.fromEntries(
          roomSides.flatMap((side) => {
            const s = r.faces.get(side);
            return s ? [[side, s.code]] : [];
          })
        ),
      })),
      projectors: projectors.map((p) => ({
        code: p.code,
        pos: p.group.position.toArray(),
        rot: rot(p.group),
        target: p.target,
        width: p.width,
        height: p.height,
        throwRatio: p.throwRatio,
        shiftV: p.shiftV,
        mount: p.mount,
        ...(p.rough && { rough: true }),
      })),
      points: points.map(pointDef),
    };
  }

  /* ---------- outliner ---------- */
  const titleOf = ({
    code,
    name,
    screen,
  }: Pick<Solid, "code" | "name" | "screen">) =>
    `${screen ? t.displayRow(screen.n) : names.code(code)} ${names.name(name)}`;
  // 一覧には最大3台の印を並べる。各面の割合は選択欄で全台分を確認できる。
  function chips(f: Face) {
    const hits = f.hits.map((h, i) => ({ h, i })).filter(({ h }) => lit(h));
    if (!hits.length) return `<span class="se-chip-none">${t.dark}</span>`;
    const marks = hits.slice(0, 3).map(({ h, i }) => {
      const p = projectors[i]!;
      const label = t.hitFrom(p.n, pct(h.frac));
      return `<span class="se-chip" data-projector="${p.n}" style="--se-c: var(${p.colorVar})" title="${label}" aria-label="${label}">${p.n}</span>`;
    });
    if (hits.length > 3) marks.push(`+${hits.length - 3}`);
    return marks.join("");
  }

  function renderTree() {
    refreshScreens();
    const scroll = treeEl.scrollTop;
    const focus = treeEl.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset
      : null;
    const objects: string[] = [];
    const lights = (all: Face[]) => {
      const n = all.filter((f) => f.hits.some(lit)).length;
      return `<span class="${n === 0 ? "se-chip-none" : "se-muted"}" title="${t.litTitle}">${t.litOf(n, all.length)}</span>`;
    };
    const faceRow = (f: Face, isRoom: boolean) =>
      `<li><button class="se-row ${isRoom ? "se-room" : "se-row-face"}" type="button" data-face="${f.id}" data-code="${esc(f.code)}" aria-pressed="${sel?.type === "face" && sel.face === f}">
      ${isRoom ? "" : `<code>${esc(f.shown)}</code>`}
      <span class="se-nm">${esc(isRoom ? names.name(f.solid.name) : f.label)}</span>
      <span class="se-chips">${chips(f)}</span></button></li>`;
    const roomRows = rooms.map((r) => {
      const code = esc(r.code);
      const shown = esc(names.code(r.code));
      const open = expanded.has(roomKey(r));
      const own = roomSides.flatMap((side) => r.faces.get(side)?.faces ?? []);
      return `<li>
        <div class="se-object">
          <button type="button" data-toggle="${esc(roomKey(r))}" aria-label="${t.facesOf(shown)}" aria-expanded="${open}"></button>
          <button type="button" class="se-row" data-room="${code}" data-code="${code}" aria-pressed="${sel?.type === "room" && sel.room === r}">
            <span class="se-nm">${shown}</span>
            <span class="se-chips">${lights(own)}</span>
          </button>
        </div>
        ${open ? `<ul>${own.map((f) => faceRow(f, true)).join("")}</ul>` : ""}
      </li>`;
    });
    for (const s of solids) {
      if (s.owner || s.pixels) continue;
      const code = esc(s.code);
      const open = expanded.has(s.code);
      const plane = single(s.kind);
      const selected =
        (sel?.type === "solid" && sel.solid === s) ||
        (plane && sel?.type === "face" && sel.face.solid === s);
      objects.push(`<li>
        <div class="se-object">
          ${plane ? "" : `<button type="button" data-toggle="${code}" aria-label="${t.facesOf(code)}" aria-expanded="${open}"></button>`}
          <button type="button" class="se-row" data-solid="${s.id}" data-code="${code}" aria-pressed="${selected}">
            <code>${code}</code><span class="se-nm">${esc(names.name(s.name))}</span>
            <span class="se-chips">${plane ? chips(s.faces[0]!) : lights(s.faces)}</span>
          </button>
        </div>
        ${!plane && open ? `<ul>${s.faces.map((f) => faceRow(f, false)).join("")}</ul>` : ""}
      </li>`);
    }
    part("room").innerHTML =
      roomRows.join("") || `<li class="se-empty">${t.noRooms}</li>`;
    part("room-count").textContent = String(rooms.length);
    part("solids").innerHTML =
      objects.join("") || `<li class="se-empty">${t.noObjects}</li>`;
    part("solid-count").textContent = String(objects.length);
    part("projector-count").textContent = t.outputCount(outputCount());
    const projectorRows = projectors.map(
      (p) =>
        `<li><button type="button" class="se-row" data-projector="${p.id}" data-code="PJ${p.n}" aria-pressed="${sel?.type === "projector" && sel.projector === p}">
        <span class="se-swatch" style="--se-c: var(${p.colorVar})"></span>PJ ${p.n}
        <span class="se-nm se-muted">${esc(names.name(p.mount))}</span>
      </button></li>`
    );
    const displayRows = displays().map((s) => {
      const { colorVar, n } = s.screen!;
      const code = esc(s.code);
      return `<li><button type="button" class="se-row" data-solid="${s.id}" data-code="${code}" aria-pressed="${sel?.type === "solid" && sel.solid === s}">
        <span class="se-swatch" style="--se-c: var(${colorVar})"></span>${t.displayRow(n)}
        <span class="se-nm se-muted">${esc(names.name(s.name))}</span>
      </button></li>`;
    });
    part("projectors").innerHTML =
      [...projectorRows, ...displayRows].join("") ||
      `<li class="se-empty">${t.noOutputs}</li>`;
    part("point-count").textContent = String(points.length);
    part("points").innerHTML =
      points
        .map((p) => {
          const code = esc(p.code);
          return `<li><button type="button" class="se-row" data-point="${code}" data-code="${code}" aria-pressed="${sel?.type === "point" && sel.point === p}">
        <code>${esc(names.code(p.code))}</code><span class="se-nm">${esc(names.name(p.name))}</span>
      </button></li>`;
        })
        .join("") || `<li class="se-empty">${t.noPoints}</li>`;
    treeEl
      .querySelector("[data-seat]")!
      .setAttribute("aria-pressed", String(sel?.type === "seat"));
    treeEl.scrollTop = scroll;
    if (focus?.toggle)
      treeEl
        .querySelector<HTMLElement>(
          `[data-toggle="${CSS.escape(focus.toggle)}"]`
        )
        ?.focus({ preventScroll: true });
    else if (focus?.code)
      treeEl
        .querySelector<HTMLElement>(`[data-code="${CSS.escape(focus.code)}"]`)
        ?.focus({ preventScroll: true });
    renderSummary();
    guide.render({
      outputs: outputCount(),
      points: points.length,
      solids: solids.length - displays().length,
      projectors: projectors.length,
      rough: projectors.filter((p) => p.rough).length,
    });
  }

  /** 会場から作り始めたときと、合わせていないプロジェクタが残るステージで出す (ADR 1144)。 */
  const guideEl = part("guide");
  guideEl.hidden =
    root.dataset.venue === undefined &&
    !initial.projectors.some((p) => p.rough);
  const guide = mountGuide(guideEl, (step) => {
    const add: Partial<Record<Step, string>> = {
      outputs: "projector",
      points: "point",
      solids: "build",
    };
    if (add[step]) return addItem(add[step]);
    const projector =
      step === "match"
        ? (projectors.find((p) => p.rough) ?? projectors[0])
        : sel?.type === "projector" && !sel.projector.rough
          ? sel.projector
          : projectors.find((p) => !p.rough);
    if (!projector) return;
    select({ type: "projector", projector });
    calibration.start(step === "match" ? "cross" : "outline");
  });

  on(treeEl, "click", (e) => {
    const target = e.target as HTMLElement;
    const toggle = target.closest<HTMLElement>("[data-toggle]");
    if (toggle) {
      const c = toggle.dataset.toggle ?? "";
      if (expanded.has(c)) expanded.delete(c);
      else expanded.add(c);
      renderTree();
      return;
    }
    const b = target.closest<HTMLElement>(".se-row");
    if (!b) return;
    if (b.dataset.solid) {
      const s = solids.find((x) => x.id === b.dataset.solid);
      if (s) {
        if (s.kind !== "plane") expanded.add(s.code);
        select({ type: "solid", solid: s });
      }
    } else if (b.dataset.room) {
      const room = rooms.find((x) => x.code === b.dataset.room);
      if (room) select({ type: "room", room });
    } else if (b.dataset.face) {
      const f = faces.find((x) => x.id === b.dataset.face);
      if (f) select({ type: "face", face: f });
    } else if (b.dataset.projector) {
      const p = projectors.find((x) => x.id === b.dataset.projector);
      if (p) select({ type: "projector", projector: p });
    } else if (b.dataset.point) {
      const point = points.find((x) => x.code === b.dataset.point);
      if (point) select({ type: "point", point });
    } else if (b.hasAttribute("data-seat")) {
      select({ type: "seat" });
    }
    treeEl.querySelector<HTMLElement>('.se-row[aria-pressed="true"]')?.focus();
  });

  function renderSummary() {
    let one = 0,
      many = 0,
      none = 0,
      partial = 0;
    // 自分で映るディスプレイは、光が届かなくてもよい。
    const lightable = faces.filter((f) => !f.solid.pixels);
    for (const f of lightable) {
      const hits = f.hits.filter(lit);
      if (!hits.length) none++;
      else if (hits.length === 1) one++;
      else many++;
      if (hits.length && Math.max(...hits.map((h) => h.frac)) < 0.97) partial++;
    }
    part("facecount").textContent = t.faceCount(lightable.length);
    part("summary").innerHTML =
      `<span data-kind="one"><i class="se-key se-key-one"></i>${t.fromOne} <b>${one}</b></span>` +
      `<span data-kind="many"><i class="se-key se-key-many"></i>${t.overlap} <b>${many}</b></span>` +
      `<span data-kind="none"><i class="se-key se-key-none"></i>${t.dark} <b>${none}</b></span>` +
      `<span data-kind="partial">${t.partly} <b>${partial}</b></span>`;
  }

  /* ---------- inspector ---------- */
  const num = (k: string, label: string, val: string, step = 0.05) =>
    `<label><span>${label}</span><input class="field field-dense" type="number" step="${step}" data-k="${k}" value="${val}" autocomplete="off"></label>`;

  /** 傾きの欄は、傾いた物にだけ出す。 */
  const tilted = (g: THREE.Object3D) =>
    angle(g.rotation.x) !== "0" || angle(g.rotation.z) !== "0";

  /** 選んだ基準点からの値で見せる。基準点そのものを選んでいる間は、原点からの値にする。 */
  function origin() {
    const own = sel?.type === "point" && sel.point === base;
    return base && !own ? base.group.position : new THREE.Vector3();
  }
  function position(g: THREE.Object3D, label = t.position) {
    const from = origin();
    const others = points.filter((p) => p.group !== g);
    const picker = others.length
      ? `<label><span>${t.base}</span><select class="field field-dense" data-k="base" autocomplete="off"><option value="">${t.origin}</option>${others
          .map(
            (p) =>
              `<option value="${esc(p.code)}"${p === base ? " selected" : ""}>${esc(titleOf(p))}</option>`
          )
          .join("")}</select></label>`
      : "";
    return `<div class="se-grp"><span>${label}<small>m</small></span>${picker}<div class="se-r3">${num("px", "X", metres(g.position.x - from.x))}${num("py", "Y", metres(g.position.y - from.y))}${num("pz", "Z", metres(g.position.z - from.z))}</div></div>`;
  }
  const projectorMeta = (p: Projector) =>
    t.projectorMeta(names.name(p.mount), p.faceCount, p.partialCount);

  function renderInspector() {
    const title = part("selection-title");
    if (!sel && building) {
      title.textContent = t.build;
      insEl.replaceChildren();
      return;
    }
    if (!sel) {
      title.innerHTML = t.selection;
      insEl.innerHTML = `<div class="se-ins">
        <p>${t.emptyNote}</p>
        <p class="se-muted">${t.emptyFaces}</p>
        <p class="se-muted">${t.emptyCast}</p>
      </div>`;
      return;
    }
    if (sel.type === "seat") {
      title.innerHTML = t.seat;
      insEl.innerHTML = `<div class="se-ins">
        ${position(seat)}
        <p class="se-muted">${t.seatNote}</p>
      </div>`;
      return;
    }
    if (sel.type === "point") {
      const p = sel.point;
      title.innerHTML = `<code>${esc(names.code(p.code))}</code>${t.point}`;
      insEl.innerHTML = `<div class="se-ins">
        <div class="se-grp"><span>${t.name}</span><label><input class="field field-dense se-text" type="text" data-k="name" aria-label="${t.pointName}" maxlength="${TITLE_MAX_LENGTH}" value="${esc(names.name(p.name))}" autocomplete="off"></label></div>
        ${position(p.group)}
        ${canvas ? `<button type="button" class="button button-dense" data-pick-point aria-pressed="false">${t.pickPoint}</button>` : ""}
        <p class="se-muted">${t.pointNote}</p>
        <button type="button" class="button button-dense" data-remove-point>${t.removePoint}</button>
      </div>`;
      return;
    }
    if (sel.type === "room") {
      const room = sel.room;
      title.textContent = names.code(room.code);
      insEl.innerHTML = `<div class="se-ins">
        <div class="se-grp"><span>${t.size}<small>m</small></span><div class="se-r3">${num("w", t.width, metres(room.w))}${num("d", t.depth, metres(room.d))}${num("h", t.height, metres(room.h))}</div></div>
        ${position(room.corner, t.roomCorner)}
        <p class="se-muted">${t.roomSizeNote}</p>
        <fieldset class="se-sides"><legend>${t.sides}</legend>${(
          ["back", "front", "left", "right", "floor", "ceiling"] as const
        )
          .map(
            (side) =>
              `<label><input type="checkbox" data-room-side="${side}" autocomplete="off">${names.name(ROOM_SIDES[side].name)}</label>`
          )
          .join("")}</fieldset>
        <div data-part="room-notes"></div>
        <button type="button" class="button button-dense" data-remove-room>${t.removeRoom}</button>
      </div>`;
      renderInspectorValues();
      renderRoomNotes();
      return;
    }
    if (sel.type === "solid" && sel.solid.pixels) {
      renderDisplay(sel.solid, title);
      return;
    }
    if (sel.type === "solid") {
      const s = sel.solid,
        g = s.group;
      const P = (k: string) => fmt(s.params[k] ?? 0);
      const size =
        s.kind === "glb"
          ? `<div class="se-grp">${num("scale", t.scale, P("scale"))}<fieldset><legend>${t.combine}</legend>${s.faces.map((f, i) => `<label><input type="checkbox" data-join="${i}"/>${esc(f.shown)}</label>`).join("")}<button type="button" class="button button-dense" data-combine>${t.combineSelected}</button><button type="button" class="button button-dense" data-split>${t.split}</button></fieldset></div>`
          : s.kind === "ico"
            ? `<div class="se-grp"><span>${t.size}<small>m</small></span><div class="se-r3">${num("r", t.radius, P("r"))}</div></div>`
            : s.kind === "plane"
              ? `<div class="se-grp"><span>${t.size}<small>m</small></span><div class="se-r3">${num("w", t.width, P("w"))}${num("h", t.height, P("h"))}</div></div>`
              : s.kind === "outline"
                ? ""
                : s.kind === "column"
                  ? `<div class="se-grp"><span>${t.size}<small>m</small></span><div class="se-r3">${num("h", t.height, P("h"))}</div></div>`
                  : `<div class="se-grp"><span>${t.size}<small>m</small></span><div class="se-r3">${num("w", t.width, P("w"))}${num("h", t.height, P("h"))}${num("d", t.depth, P("d"))}</div></div>`;
      const dark = s.faces.filter((f) => !f.hits.some(lit));
      title.innerHTML = `<code>${esc(s.code)}</code>${esc(names.name(s.name))}`;
      insEl.innerHTML = `<div class="se-ins">
        ${position(g)}
        ${size}
        <div class="se-grp"><span>${t.rotation}<small>°</small></span><div class="se-r3">${tilted(g) ? num("rx", "X", angle(g.rotation.x), 5) : ""}${num("ry", "Y", angle(g.rotation.y), 5)}${tilted(g) ? num("rz", "Z", angle(g.rotation.z), 5) : ""}</div></div>
        <p class="se-muted">${t.lit(s.faces.length - dark.length, s.faces.length)}${single(s.kind) ? "" : ` ${t.pressAgain}`}</p>
        ${dark.length ? `<p class="se-callout se-callout-bad">${t.darkFaces(dark.map((f) => esc(f.shown)).join(t.separator))}</p>` : ""}
      </div>`;
      return;
    }
    if (sel.type === "face") {
      const f = sel.face;
      const { owner } = f.solid;
      const hits = f.hits.map((h, i) => ({ h, i })).filter(({ h }) => lit(h));
      const total = Math.min(
        1,
        hits.reduce((a, { h }) => a + h.frac, 0)
      );
      const lis = projectors
        .map((p, i) => {
          const h = f.hits[i];
          const ok = lit(h);
          return `<li data-projector="${p.n}" style="--se-c: var(${p.colorVar})"><span class="se-hit-name">PJ ${p.n}</span><span class="se-bar-track"><span class="se-bar-fill" style="inline-size:${Math.round((h?.frac ?? 0) * 100)}%"></span></span><span class="se-hit-pct">${ok && h ? `${pct(h.frac)}%` : "—"}</span>${ok && h ? `<small>${t.density(Math.round(h.ppm), fmt(h.ppm / 100, 1))}</small>` : ""}</li>`;
        })
        .join("");
      let note: string;
      const first = hits[0];
      if (f.solid.pixels)
        note = first ? `<p class="se-callout">${t.lightOnDisplay}</p>` : "";
      else if (!first)
        note = `<p class="se-callout se-callout-bad">${t.noLight}</p>`;
      else if (hits.length > 1)
        note = `<p class="se-callout">${t.manyLights(hits.length)}</p>`;
      else if (first.h.frac < 0.97)
        note = `<p class="se-callout">${t.partLight(pct(first.h.frac))}</p>`;
      else note = `<p class="se-muted">${t.fullLight(first.i + 1)}</p>`;
      const name = single(f.solid.kind)
        ? esc(names.name(f.solid.name))
        : `${esc(names.name(f.solid.name))} · ${esc(f.label)}`;
      title.innerHTML = name;
      insEl.innerHTML = `<div class="se-ins">
        <p class="se-muted">${t.area(fmt(f.area), f.solid.kind === "glb" ? "GLB" : f.pts.length === 3 ? t.triangle : f.solid.outline && f.pts.length > 4 ? t.polygon(f.pts.length) : t.quad)}${f.solid.owner ? "" : t.ofObject}<button type="button" class="se-link" data-up>${esc(owner ? names.code(owner.code) : titleOf(f.solid))}</button></p>
        <div class="se-grp"><span>${t.lightShare}</span><ul class="se-hits" data-part="hits">${lis}</ul></div>
        <p class="se-muted">${t.total(pct(total))}</p>
        ${note}
      </div>`;
      const up = insEl.querySelector<HTMLElement>("[data-up]");
      if (up)
        on(up, "click", () =>
          select(
            owner
              ? { type: "room", room: owner }
              : { type: "solid", solid: f.solid }
          )
        );
      return;
    }
    const p = sel.projector,
      g = p.group;
    title.innerHTML = `<i class="se-swatch" style="--se-c: var(${p.colorVar})"></i>${t.projectorName(p.n)}`;
    insEl.innerHTML = `
      <div class="se-ins">
        <p class="se-muted" data-part="projector-meta">${esc(projectorMeta(p))}</p>
        ${p.rough ? `<p class="se-callout">${tg.rough}</p><button type="button" class="button button-dense" data-keep>${tg.keep}</button>` : ""}
        ${position(g)}
        <div class="se-grp"><span>${t.rotation}<small>°</small></span><div class="se-r3">
          ${num("yaw", t.yaw, fmt(toDeg(g.rotation.y), 1), 1)}
          ${num("pitch", t.pitch, fmt(toDeg(g.rotation.x), 1), 1)}
          ${num("roll", t.roll, fmt(toDeg(g.rotation.z), 1), 1)}
        </div></div>
      </div>
      <details>
        <summary>${t.lens}<small data-part="lens-ratio">${t.throwRatio} ${fmt(p.throwRatio)}</small></summary>
        <div class="se-ins">
          <div class="se-r3">${num("throw", t.throwRatio, fmt(p.throwRatio))}${num("shift", t.shift, fmt(p.shiftV))}</div>
          <p class="se-muted">${t.throwNote}</p>
        </div>
      </details>
      <details>
        <summary>${t.resolution}<small data-part="resolution"></small></summary>
        <div class="se-ins">
          <select class="field field-dense" aria-label="${t.resolutionChoices}" data-k="res" autocomplete="off"></select>
          <div class="se-r3">${num("width", t.width, String(p.width), 1)}${num("height", t.height, String(p.height), 1)}</div>
        </div>
      </details>`;
    syncResolution(p);
    const keep = insEl.querySelector<HTMLElement>("[data-keep]");
    if (keep)
      on(keep, "click", () => {
        p.rough = false;
        markDirty("look", lookChanged(snapshot()));
        renderTree();
        renderInspector();
        insEl.querySelector<HTMLElement>("input")?.focus();
      });
  }

  function renderDisplay(s: Solid, title: HTMLElement) {
    const { group: g, params } = s;
    const [width, height] = s.pixels!;
    const w = params.w!,
      h = params.h!;
    const { colorVar, n } = s.screen!;
    const gap = Math.abs((w * height) / (h * width) - 1) > ASPECT_GAP;
    title.innerHTML = `<i class="se-swatch" style="--se-c: var(${colorVar})"></i>${t.displayRow(n)}`;
    insEl.innerHTML = `<div class="se-ins">
        <div class="se-grp"><span>${t.name}</span><label><input class="field field-dense se-text" type="text" data-k="name" aria-label="${t.displayName}" maxlength="${TITLE_MAX_LENGTH}" value="${esc(names.name(s.name))}" autocomplete="off"></label></div>
        ${position(g, t.screenCenter)}
        <div class="se-grp"><span>${t.rotation}<small>°</small></span><div class="se-r3">${num("rx", "X", angle(g.rotation.x), 5)}${num("ry", "Y", angle(g.rotation.y), 5)}${num("rz", "Z", angle(g.rotation.z), 5)}</div></div>
        <div class="se-grp"><span>${t.screenSize}<small>m</small></span><div class="se-r3">${num("w", t.width, metres(w), 0.01)}${num("h", t.height, metres(h), 0.01)}${num("inch", t.diagonal, fmt(Math.hypot(w, h) / INCH, 1), 1)}</div></div>
        ${gap ? `<p class="se-callout">${t.aspectGap}</p>` : ""}
        <div class="se-grp"><span>${t.resolution}<small data-part="resolution"></small></span>
          <select class="field field-dense" aria-label="${t.resolutionChoices}" data-k="res" autocomplete="off"></select>
          <div class="se-r3">${num("width", t.width, String(width), 1)}${num("height", t.height, String(height), 1)}</div>
        </div>
        <button type="button" class="button button-dense" data-turn-display>${t.turnDisplay}</button>
        ${s.faces.some((f) => f.hits.some(lit)) ? `<p class="se-callout">${t.lightOnDisplay}</p>` : ""}
        <button type="button" class="button button-dense" data-copy-display>${t.copyDisplay}</button>
        <button type="button" class="button button-dense" data-remove-display>${t.removeDisplay}</button>
      </div>`;
    syncResolution({ width, height });
  }

  /** 寸法か解像度を変えた後に、映す図形と欄をそろえる。 */
  function displayChanged(s: Solid, focus = "") {
    measure.resized(s.group);
    align.resized(s.group);
    buildFaces(s);
    faces = solids.flatMap((x) => x.faces);
    markDirty("projection", changes(savedScene, snapshot()).projection);
    select({ type: "solid", solid: s });
    insEl.querySelector<HTMLElement>(focus || "[data-k]")?.focus();
    scheduleCoverage(0);
  }

  // 入力欄を作り直すと、開いた設定とキー操作中のフォーカスが失われる。
  function syncResolution(p: Pick<Output, "width" | "height">) {
    const size = `${p.width}x${p.height}`;
    const sizes = new Set([
      "1920x1080",
      "1280x800",
      "1024x768",
      "3840x2160",
      ...(p.height > p.width ? ["1080x1920", "2160x3840"] : []),
      size,
    ]);
    const list = insEl.querySelector('[data-k="res"]')!;
    list.replaceChildren(
      ...Array.from(
        sizes,
        (value) =>
          new Option(value.replace("x", "×"), value, false, value === size)
      )
    );
    part("resolution").textContent = size.replace("x", " × ");
    insEl.querySelector<HTMLInputElement>('[data-k="width"]')!.value = String(
      p.width
    );
    insEl.querySelector<HTMLInputElement>('[data-k="height"]')!.value = String(
      p.height
    );
  }

  /** 部屋を変えても中の物は動かさないので、出てしまった物を名前で知らせる。 */
  function renderRoomNotes() {
    const spaces = rooms.map(roomSpace);
    const outside = (points: Vec3[]) =>
      !spaces.some((space) => contains(space, points));
    const v = new THREE.Vector3();
    const out = [
      ...solids
        .filter((s) => {
          if (s.owner) return false;
          s.group.updateWorldMatrix(true, false);
          return outside(
            s.faces.flatMap((f) =>
              f.pts.map((p) =>
                v.copy(p).applyMatrix4(s.group.matrixWorld).toArray()
              )
            )
          );
        })
        .map(titleOf),
      ...projectors
        .filter((p) => outside([p.group.position.toArray()]))
        .map((p) => `PJ ${p.n}`),
      ...(outside([seat.position.toArray()]) ? [t.seat] : []),
    ];
    part("room-notes").innerHTML = out.length
      ? `<p class="se-callout">${t.outsideRoom(out.map(esc).join(t.separator))}</p>`
      : "";
  }

  function renderInspectorValues() {
    if (!sel || sel.type === "face") return;
    const from = origin();
    if (sel.type === "room") {
      const { room } = sel;
      const { pos, w, d, h } = roomSpace(room);
      const values = {
        w,
        d,
        h,
        px: pos[0] - from.x,
        py: pos[1] - from.y,
        pz: pos[2] - from.z,
      };
      for (const [k, n] of Object.entries(values))
        insEl.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!.value =
          metres(n);
      for (const box of insEl.querySelectorAll<HTMLInputElement>(
        "[data-room-side]"
      )) {
        box.checked = room.faces.has(box.dataset.roomSide as RoomSide);
        box.disabled = box.checked && room.faces.size === 1;
        box.title = box.disabled ? t.lastSide : "";
      }
      return;
    }
    const g =
      sel.type === "solid"
        ? sel.solid.group
        : sel.type === "projector"
          ? sel.projector.group
          : sel.type === "point"
            ? sel.point.group
            : seat;
    const set = (k: string, val: string) => {
      const el = insEl.querySelector<HTMLInputElement>(`[data-k="${k}"]`);
      if (el && document.activeElement !== el) el.value = val;
    };
    set("px", metres(g.position.x - from.x));
    set("py", metres(g.position.y - from.y));
    set("pz", metres(g.position.z - from.z));
    if (sel.type === "solid") {
      set("rx", angle(g.rotation.x));
      set("ry", angle(g.rotation.y));
      set("rz", angle(g.rotation.z));
    } else if (sel.type === "projector") {
      set("yaw", fmt(toDeg(g.rotation.y), 1));
      set("pitch", fmt(toDeg(g.rotation.x), 1));
      set("roll", fmt(toDeg(g.rotation.z), 1));
    }
  }

  on(insEl, "click", (e) => {
    if (
      sel?.type === "room" &&
      (e.target as HTMLElement).closest("[data-remove-room]")
    )
      return removeRoom(sel.room);
    if (sel?.type === "point") {
      const { point } = sel;
      const button = (e.target as HTMLElement).closest("button");
      if (button?.hasAttribute("data-remove-point")) removePoint(point);
      if (button?.hasAttribute("data-pick-point"))
        setPicking({
          button: "data-pick-point",
          done(at) {
            point.group.position.copy(at);
            setPicking(null);
            pointChanged();
          },
        });
      return;
    }
    if (sel?.type === "solid" && sel.solid.pixels) {
      const button = (e.target as HTMLElement).closest("button");
      if (button) clickDisplay(sel.solid, button);
      return;
    }
    const b = (e.target as HTMLElement).closest(
      "button[data-combine], button[data-split]"
    );
    if (!b || sel?.type !== "solid" || sel.solid.kind !== "glb") return;
    const s = sel.solid;
    if (b.hasAttribute("data-split")) s.groups = [];
    else {
      const chosen = Array.from(
        insEl.querySelectorAll<HTMLInputElement>("[data-join]:checked"),
        (node) => s.faces[Number(node.dataset.join)]!
      );
      if (chosen.length < 2) {
        statusEl.textContent = t.combineMore;
        return;
      }
      s.groups = s.faces
        .filter((f) => !chosen.includes(f) && (f.indices?.length ?? 0) > 1)
        .map((f) => f.indices!);
      s.groups.push(chosen.flatMap((f) => f.indices!));
    }
    buildFaces(s);
    faces = solids.flatMap((x) => x.faces);
    markDirty("projection");
    computeCoverage();
    select({ type: "solid", solid: s });
  });
  function clickDisplay(s: Solid, { dataset }: HTMLButtonElement) {
    if ("removeDisplay" in dataset) removeSolid(s);
    else if ("turnDisplay" in dataset) {
      const { w, h } = s.params as { w: number; h: number };
      s.params = { w: h, h: w };
      s.pixels = [s.pixels![1], s.pixels![0]];
      displayChanged(s, "[data-turn-display]");
    } else if ("copyDisplay" in dataset) {
      if (!canAdd()) return;
      const def = snapshot().solids[solids.indexOf(s)]!;
      // 隣に、画面の向きに沿って並べる。
      const pos = new THREE.Vector3(s.params.w! + 0.05, 0, 0)
        .applyQuaternion(s.group.quaternion)
        .add(s.group.position)
        .toArray();
      added(addSolid({ ...def, code: nextOutputCode("DP"), pos }));
    }
  }
  /** 出力と立体の上限に届いていなければ true。届いていれば理由を出す。 */
  function canAdd() {
    if (outputCount() >= MAX_OUTPUTS)
      statusEl.textContent = t.tooManyOutputs(MAX_OUTPUTS);
    else if (solids.length >= MAX_SOLIDS) statusEl.textContent = t.tooManyFaces;
    else return true;
    return false;
  }
  function changeDisplay(s: Solid, k: string, el: HTMLInputElement) {
    const n = parseFloat(el.value);
    if (k === "name") {
      const name = el.value.trim();
      if (!name) {
        el.value = names.name(s.name);
        statusEl.textContent = t.badName;
        return true;
      }
      el.value = s.name = name;
      renderTree();
      renderTools();
      markDirty("look", lookChanged(snapshot()));
      return true;
    }
    if (k === "w" || k === "h" || k === "inch") {
      if (!(n >= 0.05)) {
        renderInspector();
        return true;
      }
      if (k === "inch") {
        const [x, y] = s.pixels!;
        const scale = (n * INCH) / Math.hypot(x, y);
        s.params = { w: x * scale, h: y * scale };
      } else s.params[k] = n;
    } else if (k === "res") {
      s.pixels = el.value.split("x").map(Number) as [number, number];
    } else if (k === "width" || k === "height") {
      if (!Number.isInteger(n) || n < 1 || n > 8192) {
        el.value = String(s.pixels![k === "width" ? 0 : 1]);
        statusEl.textContent = t.badResolution;
        return true;
      }
      s.pixels = k === "width" ? [n, s.pixels![1]] : [s.pixels![0], n];
    } else return false;
    displayChanged(s, `[data-k="${k}"]`);
    return true;
  }

  function changeRoom(room: Room, el: HTMLInputElement) {
    const n = el.valueAsNumber;
    const k = el.dataset.k;
    if (k === "w" || k === "d" || k === "h") {
      if (!validSize(n)) {
        renderInspectorValues();
        statusEl.textContent = t.badRoomSize(ROOM_MIN, ROOM_MAX);
        return;
      }
      room[k] = n;
    } else {
      if (!(Math.abs(n) <= ROOM_MAX)) {
        renderInspectorValues();
        statusEl.textContent = t.badPosition(ROOM_MAX);
        return;
      }
      const { position } = room.corner;
      const from = origin();
      if (k === "px") position.x = n + from.x;
      if (k === "py") position.y = Math.max(0, n + from.y);
      if (k === "pz") position.z = n + from.z;
    }
    layoutRoom(room);
    roomChanged();
  }

  function changePoint(p: Point, el: HTMLInputElement) {
    if (el.dataset.k === "name") {
      const name = el.value.trim();
      if (!name) {
        el.value = names.name(p.name);
        statusEl.textContent = t.badName;
        return;
      }
      el.value = p.name = name;
      renderTree();
      renderTools();
    } else {
      const n = el.valueAsNumber;
      if (!Number.isFinite(n)) return renderInspectorValues();
      const from = origin();
      if (el.dataset.k === "px") p.group.position.x = n + from.x;
      if (el.dataset.k === "py") p.group.position.y = n + from.y;
      if (el.dataset.k === "pz") p.group.position.z = n + from.z;
    }
    pointChanged();
  }

  on(insEl, "change", (e) => {
    const { dataset, value } = e.target as HTMLInputElement;
    if (dataset.k === "base") {
      base = points.find((p) => p.code === value) ?? null;
      renderInspectorValues();
      return;
    }
    if (sel?.type === "point")
      return changePoint(sel.point, e.target as HTMLInputElement);
    if (sel?.type === "room") {
      const { room } = sel;
      const input = e.target as HTMLInputElement;
      if (!input.dataset.roomSide) return changeRoom(room, input);
      const side = input.dataset.roomSide as RoomSide;
      toggleRoomFace(room, side, input.checked);
      // 上限で足せなかったときは、その理由を残して選択だけを戻す。
      if (room.faces.has(side) !== input.checked) renderInspectorValues();
      else roomChanged();
      return;
    }
    const el = (e.target as HTMLElement).closest<HTMLInputElement>("[data-k]");
    if (!el || !sel) return;
    const k = el.dataset.k ?? "";
    if (
      sel.type === "solid" &&
      sel.solid.pixels &&
      changeDisplay(sel.solid, k, el)
    )
      return;
    const val = parseFloat(el.value);
    if (k !== "res" && !Number.isFinite(val)) return;
    const from = origin();
    if (sel.type === "solid") {
      const s = sel.solid,
        g = s.group;
      if (k === "px") g.position.x = val + from.x;
      if (k === "py") g.position.y = Math.max(0, val + from.y);
      if (k === "pz") g.position.z = val + from.z;
      if (k === "rx") g.rotation.x = deg(val);
      if (k === "ry") g.rotation.y = deg(val);
      if (k === "rz") g.rotation.z = deg(val);
      if (["w", "h", "d", "r", "scale"].includes(k) && val >= 0.05) {
        s.params[k] = val;
        measure.resized(g);
        align.resized(g);
        buildFaces(s);
        faces = solids.flatMap((x) => x.faces);
        select({ type: "solid", solid: s });
      }
    } else if (sel.type === "projector") {
      const p = sel.projector,
        g = p.group;
      if (k === "px") g.position.x = val + from.x;
      if (k === "py") g.position.y = val + from.y;
      if (k === "pz") g.position.z = val + from.z;
      if (k === "yaw") g.rotation.y = deg(val);
      if (k === "pitch") g.rotation.x = deg(val);
      if (k === "roll") g.rotation.z = deg(val);
      if (k === "throw" && val >= 0.2) {
        p.throwRatio = val;
        part("lens-ratio").textContent = `${t.throwRatio} ${fmt(val)}`;
      }
      if (k === "shift") p.shiftV = Math.max(-1, Math.min(1, val));
      if (k === "width" || k === "height") {
        if (!Number.isInteger(val) || val < 1 || val > 8192) {
          el.value = String(p[k]);
          statusEl.textContent = t.badResolution;
          return;
        }
        p[k] = val;
        makeTargets(p);
        syncResolution(p);
      }
      if (k === "res") {
        const [w, h] = el.value.split("x").map(Number);
        if (w && h) {
          p.width = w;
          p.height = h;
          makeTargets(p);
          syncResolution(p);
        }
      }
    } else if (sel.type === "seat") {
      if (k === "px") seat.position.x = val + from.x;
      if (k === "py") seat.position.y = Math.max(0, val + from.y);
      if (k === "pz") seat.position.z = val + from.z;
      markDirty("look");
      return;
    } else return;
    markDirty("projection");
    scheduleCoverage(0);
  });

  /* ---------- the projector's view ---------- */
  const pvCam = new THREE.PerspectiveCamera();

  function renderPviewButtons() {
    const tabs = part("pview-tabs");
    const all = outputs();
    const key = JSON.stringify([projectors.length, all.map((o) => o.colorVar)]);
    // 再計算や出力の切り替えで、キーボードフォーカスを失わないようにする。
    if (tabs.dataset.key !== key) {
      tabs.dataset.key = key;
      tabs.innerHTML = all
        .map(
          (p, i) =>
            `<button type="button" data-pv="${i}" style="--se-c: var(${p.colorVar})">${t.output(p.n)}</button>`
        )
        .join("");
      part("pviews").replaceChildren(
        ...projectors.map(
          (p, i) =>
            new Option(`PJ ${p.n}`, `p${i}`, false, viewName === `p${i}`)
        )
      );
      views.value = viewName;
    }
    tabs.querySelectorAll("button").forEach((button, i) => {
      button.setAttribute("aria-pressed", String(i === panelProjector));
    });
    const active = tabs.children[panelProjector];
    if (active && tabs.scrollWidth > tabs.clientWidth) {
      const box = tabs.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < box.left)
        tabs.scrollLeft -= Math.ceil(box.left - tab.left);
      if (tab.right > box.right)
        tabs.scrollLeft += Math.ceil(tab.right - box.right);
    }
  }
  on(part("pview-tabs"), "click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-pv]");
    if (!b) return;
    panelProjector = Number(b.dataset.pv);
    renderPanelChrome();
  });

  function renderPanelChrome() {
    panel = true;
    redraw = true;
    renderPviewButtons();
    const all = outputs();
    const p = all[panelProjector] ?? all[0];
    pvStage.parentElement!.hidden = !p;
    if (!p) return;
    const wPx = Math.max(1, pvStage.clientWidth || 300);
    const hPx = Math.min(
      1024,
      Math.max(1, Math.round((wPx * p.height) / p.width))
    );
    panelRenderer?.setSize(wPx, hPx, false);
    pvStage.style.aspectRatio = `${wPx} / ${hPx}`;
    pvStage.style.setProperty("--se-c", `var(${p.colorVar})`);
    pvOverlay.width = wPx * 2;
    pvOverlay.height = hPx * 2;
    const pi = all.indexOf(p);
    const inside = faces
      .map((f) => ({ f, h: f.hits[pi] }))
      .filter(({ h }) => lit(h))
      .sort((a, b) => (b.h?.frac ?? 0) - (a.h?.frac ?? 0));
    const projector = projectors[pi];
    part("pview-cap").textContent = projector
      ? t.outputFaces(inside.length, projector.partialCount)
      : t.displayPicture;
    part("pview-res").textContent = `${p.width}×${p.height}`;
    part("pview-list").innerHTML = inside
      .map(
        ({ f, h }) =>
          `<li class="${(h?.frac ?? 0) < 0.97 ? "se-part" : ""}"><span>${esc(f.shown)} ${esc(f.label)}</span><span>${pct(h?.frac ?? 0)}%</span></li>`
      )
      .join("");
    drawPanelLabels();
  }

  function drawPanelLabels() {
    const p = projectors[panelProjector];
    const g = pvOverlay.getContext("2d");
    const { screen } = displays()[panelProjector - projectors.length] ?? {};
    if (g && screen)
      g.drawImage(screen.picture, 0, 0, pvOverlay.width, pvOverlay.height);
    if (!p || !g) return;
    const pi = projectors.indexOf(p);
    const W = pvOverlay.width,
      H = pvOverlay.height;
    g.clearRect(0, 0, W, H);
    g.font = `600 ${Math.round(W / 34)}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const labels: {
      cx: number;
      cy: number;
      text: string;
      partial: boolean;
      selected: boolean;
    }[] = [];
    const groups = new Map<Solid, { w: number; cx: number; cy: number }>();
    for (const f of faces) {
      const h = f.hits[pi];
      if (!h || !lit(h)) continue;
      const selected = sel?.type === "face" && sel.face === f;
      const open =
        !!sel &&
        ((sel.type === "solid" && sel.solid === f.solid) ||
          (sel.type === "room" && sel.room === f.solid.owner) ||
          (sel.type === "face" && sel.face.solid === f.solid));
      if (f.solid.kind === "ico" && !open) {
        const q = groups.get(f.solid) ?? { w: 0, cx: 0, cy: 0 };
        q.w += h.area;
        q.cx += h.cx * h.area;
        q.cy += h.cy * h.area;
        groups.set(f.solid, q);
        continue;
      }
      if (h.area < 0.05 && !selected && !open) continue;
      labels.push({
        cx: h.cx,
        cy: h.cy,
        text: f.shown,
        partial: h.frac < 0.97,
        selected,
      });
    }
    for (const [s, q] of groups)
      labels.push({
        cx: q.cx / q.w,
        cy: q.cy / q.w,
        text: t.labelFaces(s.code, s.faces.length),
        partial: false,
        selected: false,
      });
    for (const l of labels) {
      const x = (l.cx * 0.5 + 0.5) * W,
        y = (1 - (l.cy * 0.5 + 0.5)) * H;
      const tw = g.measureText(l.text).width + 8;
      g.fillStyle = l.selected ? token("--accent") : token("--ink");
      g.globalAlpha = l.selected ? 1 : 0.8;
      g.fillRect(x - tw / 2, y - W / 60 - 2, tw, W / 30 + 4);
      g.globalAlpha = 1;
      g.fillStyle = l.selected
        ? token("--on-accent")
        : l.partial
          ? token("--warn")
          : token("--paper");
      g.fillText(l.text, x, y + 1);
    }
  }

  const helpers = () => [
    grid,
    seat,
    measure.overlay,
    align.overlay,
    builder.overlay,
    calibration.overlay,
    ...points.map((p) => p.group),
    ...(gizmoHelper ? [gizmoHelper] : []),
    ...projectors.flatMap((q) => [q.group, q.beam, q.frame]),
  ];

  function renderPanel() {
    const p = projectors[panelProjector];
    if (!p || !panelRenderer) return;
    updateCamera(p);
    pvCam.copy(p.cam);
    const hide = helpers();
    const vis = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    // 先に光を遮る面の深度だけを置く。裏から見える壁は地の色のまま残り、その奥は映らない。
    pvCam.layers.set(1);
    scene.overrideMaterial = depthMat;
    panelRenderer.render(scene, pvCam);
    scene.overrideMaterial = null;
    pvCam.layers.set(2);
    const mains = faces.map((f) => f.mesh.material);
    for (const f of faces) {
      f.panelMat.color
        .copy(f.idColor)
        .multiplyScalar(selectedLevel(f) ? 1 : 0.42);
      (f.mesh as THREE.Mesh).material = f.panelMat;
      f.line.material = lineMatPanel;
    }
    panelRenderer.autoClear = false;
    panelRenderer.render(scene, pvCam);
    panelRenderer.autoClear = true;
    hide.forEach((o, i) => (o.visible = vis[i] ?? true));
    faces.forEach((f, i) => {
      f.mesh.material = mains[i]!;
      f.line.material =
        sel?.type === "face" && sel.face === f ? lineMatSel : lineMatMain;
    });
  }

  /* ---------- views and modes ---------- */
  const VIEWS: Record<string, { pos: Vec3; target: Vec3 }> = {
    all: { pos: [7.2, 4.3, 2.6], target: [-0.6, 1.0, -1.1] },
    seat: { pos: [0.3, 1.45, 2.2], target: [-0.3, 1.0, -2.2] },
    top: { pos: [0.01, 11, 0.6], target: [0, 0, -0.2] },
  };
  // 上の視点は初期の部屋に合わせてある。模型の大きさに比例させ、広い会場も見渡せるようにする。
  const START = {
    center: new THREE.Vector3(0, 1.5, 0),
    radius: Math.hypot(8, 3, 6) / 2,
  };
  function modelBounds() {
    const box = new THREE.Box3();
    for (const s of solids) box.expandByObject(s.group);
    return box;
  }
  function fitGrid() {
    const { min, max } = modelBounds();
    const reach = solids.length ? Math.max(-min.x, -min.z, max.x, max.z) : 0;
    const k = Math.max(1, Math.ceil(reach / 10 - 0.001));
    grid.scale.set(k, 1, k);
  }
  type Picker = HTMLElement & Pick<HTMLSelectElement, "value" | "disabled">;
  const views = part<Picker>("views");
  const modes = part<Picker>("modes");
  const axes = part("axes");
  const axisButtons = (["x", "y", "z"] as const).map((axis, index) => {
    const button = axes.querySelector<HTMLButtonElement>(
      `[data-axis="${axis}"]`
    )!;
    const g = axes.querySelector(`[data-direction="${axis}"]`)!;
    on(button, "click", () => {
      const reverse =
        viewName === axis ||
        (viewName !== "-" + axis && button.dataset.side === "-");
      setView(reverse ? "-" + axis : axis);
    });
    return {
      axis,
      index,
      button,
      label: button.querySelector("span")!,
      line: g.querySelector("line")!,
      dot: g.querySelector("circle")!,
    };
  });

  // カメラから見た世界座標の各軸を、中心を原点とする 100 × 100 の図へ投影する。
  const direction = new THREE.Vector3();
  const inverse = new THREE.Quaternion();
  function drawAxes() {
    inverse.copy(camera.quaternion).invert();
    const placed: { x: number; y: number }[] = [];
    for (const { axis, index, button, label, line, dot } of axisButtons) {
      direction.set(0, 0, 0).setComponent(index, 37).applyQuaternion(inverse);
      direction.y *= -1;
      // 斜めから見ると異なる軸の正側が重なる。後の軸は負側にラベルを置く。
      const reverse = placed.some(
        (p) => Math.hypot(p.x - direction.x, p.y - direction.y) < 30
      );
      if (reverse) direction.negate();
      const { x, y } = direction;
      placed.push({ x, y });
      const side = reverse ? "-" : "";
      if (button.dataset.side !== side) {
        button.dataset.side = side;
        const name = side + axis.toUpperCase();
        label.textContent = name;
        button.setAttribute("aria-label", t.lookFrom(name));
        button.title = t.lookFromTitle(name);
      }
      line.setAttribute("x1", String(-x));
      line.setAttribute("y1", String(-y));
      line.setAttribute("x2", String(x));
      line.setAttribute("y2", String(y));
      dot.setAttribute("cx", String(-x));
      dot.setAttribute("cy", String(-y));
      button.style.left = 50 + x + "%";
      button.style.top = 50 + y + "%";
    }
  }
  function markView(name: string) {
    viewName = views.value = name;
  }
  orbit?.addEventListener("change", () => {
    drawAxes();
    if (viewName !== "free") markView("free");
  });

  function frameObjects(objects: THREE.Object3D[], least = 0.2) {
    if (!orbit) return;
    const bounds = new THREE.Box3();
    for (const object of objects) {
      object.updateWorldMatrix(true, true);
      bounds.expandByObject(object);
    }
    if (bounds.isEmpty()) return;
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    // 狭い方の画角に外接球を収める。横長のステージでも縦長のビューでも向きを保つ。
    const angle = Math.atan(
      Math.tan(deg(camera.fov / 2)) * Math.min(1, camera.aspect)
    );
    const distance = (Math.max(least, sphere.radius) * 1.2) / Math.sin(angle);
    const offset = camera.position
      .clone()
      .sub(orbit.target)
      .setLength(distance);
    orbit.target.copy(sphere.center);
    camera.position.copy(sphere.center).add(offset);
  }

  function setView(name: string) {
    if (gizmo?.dragging) return;
    redraw = true;
    // ドラッグ直後の慣性を消費してから視点を置き直す。
    if (orbit) {
      orbit.enableDamping = false;
      orbit.update();
      orbit.enableDamping = true;
    }
    camera.fov = 42;
    if (name === "focus") {
      const object = sel?.type === "face" ? sel.face.mesh : selectedGroup();
      if (!object) return;
      frameObjects(
        sel?.type === "room"
          ? [...sel.room.faces.values()].map((s) => s.group)
          : [object],
        // 点には大きさがないので、周りの物と見比べられる広さを写す。
        sel?.type === "point" ? 1.5 : undefined
      );
    } else if (orbit && /^-?[xyz]$/.test(name)) {
      const axis = "xyz".indexOf(name.slice(-1));
      const distance = orbit.getDistance() * (name.startsWith("-") ? -1 : 1);
      camera.position.copy(orbit.target);
      camera.position.setComponent(
        axis,
        orbit.target.getComponent(axis) + distance
      );
    } else if (name.startsWith("p")) {
      const i = Number(name.slice(1));
      const p = projectors[i];
      if (!p) return;
      updateCamera(p);
      camera.position.copy(p.cam.position);
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(p.cam.quaternion);
      orbit?.target.copy(p.cam.position).addScaledVector(fwd, 4);
      camera.fov = Math.min(80, p.cam.fov * 1.15);
      panelProjector = i;
    } else {
      const v0 = VIEWS[name] ?? VIEWS.all!;
      camera.position.set(...v0.pos);
      orbit?.target.set(...v0.target);
      if (name === "seat")
        camera.position.set(seat.position.x, 1.45, seat.position.z);
      else if (solids.length) {
        const { center, radius } = modelBounds().getBoundingSphere(
          new THREE.Sphere()
        );
        const k = radius / START.radius;
        for (const v of orbit
          ? [camera.position, orbit.target]
          : [camera.position])
          v.sub(START.center).multiplyScalar(k).add(center);
        camera.far = Math.max(200, 40 * k);
      }
    }
    camera.updateProjectionMatrix();
    orbit?.update();
    markView(name);
    renderPanelChrome();
  }
  on(views, "change", () => setView(views.value));
  on(part("home"), "click", () => setView("all"));
  on(frameSelection, "click", () => setView("focus"));
  axes.hidden = !orbit;
  if (!orbit) {
    views.disabled = true;
    part<HTMLButtonElement>("home").disabled = true;
  }

  function setMode(m: number) {
    redraw = true;
    shared.uMode.value = m;
    modes.value = String(m);
    part("legend").hidden = m !== 1;
  }
  on(modes, "change", () => setMode(Number(modes.value)));
  on(gm, "click", (e) => {
    const mode = (e.target as HTMLElement).closest<HTMLElement>("[data-gizmo]")
      ?.dataset.gizmo;
    if (mode === "select" || mode === "translate" || mode === "rotate")
      setTool(mode);
  });

  /* ---------- the shelf ---------- */
  on(part("shelf"), "click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-add]"
    );
    if (b && !b.disabled) addItem(b.dataset.add);
  });
  function addItem(kind: string | undefined) {
    if (kind === "build") return setBuilding(true);
    if (kind === "projector") {
      if (outputCount() >= MAX_OUTPUTS) {
        statusEl.textContent = t.tooManyOutputs(MAX_OUTPUTS);
        return;
      }
      const p = addProjector({
        ...roughProjector(nextOutputCode("PJ")),
        rough: !guideEl.hidden,
      });
      markDirty("projection");
      computeCoverage();
      updateBeam(p);
      select({ type: "projector", projector: p });
      return;
    }
    if (kind === "display") {
      if (!canAdd()) return;
      const width = 55 * INCH * (16 / Math.hypot(16, 9));
      const s = addSolid({
        code: nextOutputCode("DP"),
        // eslint-disable-next-line p5stage/both-languages -- 保存する識別子と既定の名前。見せるときに stage-names.ts で訳す
        name: "ディスプレイ",
        kind: "display",
        params: { w: width, h: (width * 9) / 16 },
        pixels: [1920, 1080],
        pos: [0, 1.2, 0.6],
      });
      added(s);
      return;
    }
    if (kind === "point") {
      if (points.length >= MAX_POINTS) {
        statusEl.textContent = t.tooManyPoints(MAX_POINTS);
        return;
      }
      const point = addPoint({
        code: nextPointCode(issued),
        // eslint-disable-next-line p5stage/both-languages -- 保存する識別子と既定の名前。見せるときに stage-names.ts で訳す
        name: "基準点",
        pos: points.length
          ? [Math.max(...points.map((p) => p.group.position.x)) + 1, 0, 0]
          : [0, 0, 0],
      });
      select({ type: "point", point });
      pointChanged();
      return;
    }
    if (solids.length + (kind === "room" ? 3 : 1) > MAX_SOLIDS) {
      statusEl.textContent = t.tooManyFaces;
      return;
    }
    if (kind === "room") {
      // 消した部屋の面と取り違えないよう、保存済みの版で使った識別子も避ける。
      const scenes = version ? [snapshot(), savedScene] : [snapshot()];
      const used = new Set(
        scenes.flatMap((x) => [...x.solids, ...x.rooms!].map((y) => y.code))
      );
      const right = Math.max(...rooms.map((r) => r.corner.position.x + r.w));
      const next = newRoom(
        nextRoomCode(used),
        rooms.length ? [right + 1, 0, -3] : undefined
      );
      for (const def of next.solids) addSolid(def);
      const room = addRoom(next.room);
      computeCoverage();
      select({ type: "room", room });
      roomChanged();
      return;
    }
    const code = nextCode();
    /* eslint-disable p5stage/both-languages -- 保存する識別子と既定の名前。見せるときに stage-names.ts で訳す */
    const defs: Record<string, SolidDef> = {
      box: solid(
        code,
        "箱",
        "box",
        { w: 0.6, h: 0.6, d: 0.6 },
        [0.2, 0.3, 0.2]
      ),
      prism: solid(
        code,
        "斜面",
        "prism",
        { w: 1, h: 0.5, d: 0.8 },
        [0.2, 0.25, 0.2]
      ),
      ico: solid(code, "多面体", "ico", { r: 0.35 }, [0.2, 0.35 * 0.851, 0.2]),
      wall: solid(
        code,
        "板",
        "plane",
        { w: 1.6, h: 1 },
        [2.6, 1, -1.6],
        [0, -35, 0]
      ),
    };
    /* eslint-enable p5stage/both-languages */
    const def = kind ? defs[kind] : undefined;
    if (!def) return;
    const s = addSolid(def);
    expanded.add(s.code);
    added(s);
  }

  /* ---------- loop ---------- */
  let covTimer = 0;
  function scheduleCoverage(ms: number) {
    window.clearTimeout(covTimer);
    covTimer = window.setTimeout(() => {
      computeCoverage();
      projectors.forEach(updateBeam);
      renderTree();
      if (sel?.type === "projector") {
        const meta = insEl.querySelector('[data-part="projector-meta"]');
        if (meta) meta.textContent = projectorMeta(sel.projector);
      } else if (sel?.type === "room") {
        // 寸法を続けて入力できるよう、欄は作り直さない。
        renderRoomNotes();
      } else if (sel?.type !== "point") {
        renderInspector();
      }
      renderPanelChrome();
      root.dataset.coverage = String(Number(root.dataset.coverage ?? "0") + 1);
    }, ms);
  }

  function resize() {
    const w = viewport.clientWidth,
      h = viewport.clientHeight;
    if (!w || !h) {
      // 編集内容とカメラはそのままに、案内の背後で描画し続けない。
      cancelAnimationFrame(raf);
      raf = 0;
      for (const menu of root.querySelectorAll<HTMLElement>(":popover-open")) {
        menu.hidePopover();
      }
      return;
    }
    if (!renderer) return;
    if (!raf) raf = requestAnimationFrame(frame);
    redraw = true;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderPanelChrome();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(viewport);
  ro.observe(pvStage);

  for (const el of [canvas, panelRenderer?.domElement]) {
    if (el)
      el.addEventListener("webglcontextrestored", () => {
        redraw = shadows = panel = true;
      });
  }
  const timer = new THREE.Timer();
  let raf = 0;
  function frame(t: number) {
    raf = requestAnimationFrame(frame);
    if (!renderer) return;
    timer.update(t);
    shared.uTime.value = timer.getElapsed();
    orbit?.update();
    // 視点や選択だけを変えても各出力の影は変わらない。
    if (!redraw && (sel?.type !== "face" || reduce.matches)) return;
    redraw = false;
    if (reduce.matches) shared.uTime.value = 0;
    if (shadows) {
      shadows = false;
      projectors.forEach((p, i) => {
        updateCamera(p);
        shared.uOn.value[i] = 1;
        shared.uPM.value[i]!.multiplyMatrices(
          p.cam.projectionMatrix,
          p.cam.matrixWorldInverse
        );
        shared.uPP.value[i]!.copy(p.cam.position);
        shared.uPC.value[i]!.copy(colorOf(p.colorVar));
      });
      shared.uOn.value.fill(0, projectors.length);
      const hide = helpers();
      const vis = hide.map((o) => o.visible);
      hide.forEach((o) => (o.visible = false));
      scene.overrideMaterial = depthMat;
      for (const p of projectors) {
        const i = p.n - 1;
        atlas.viewport.set(
          (i % 4) * tile,
          Math.floor(i / 4) * tile,
          tile,
          tile
        );
        atlas.scissor.copy(atlas.viewport);
        renderer.setRenderTarget(atlas);
        renderer.clear();
        renderer.render(scene, p.cam);
      }
      scene.overrideMaterial = null;
      renderer.setRenderTarget(null);
      hide.forEach((o, i) => (o.visible = vis[i] ?? true));
    }
    const own = viewName.startsWith("p")
      ? projectors[Number(viewName.slice(1))]
      : undefined;
    if (own) own.group.visible = false;
    if (viewName === "seat") seat.visible = false;
    renderer.render(scene, camera);
    if (own) own.group.visible = true;
    seat.visible = true;
    if (panel) {
      panel = false;
      renderPanel();
    }
  }

  /* ---------- boot ---------- */
  renderTools();
  renderHistory();
  setMode(0);
  setView("all");
  computeCoverage();
  projectors.forEach(updateBeam);
  renderStatus();
  renderTree();
  renderInspector();
  resize();
  renderPanelChrome();
  root.dataset.coverage = "1";
  root.dataset.ready = "true";

  return {
    snapshot,
    detailsChanged(changed: boolean) {
      dirty.details = changed;
      renderStatus();
    },
    saved(next: number) {
      version = next;
      savedScene = snapshot();
      solids.forEach((s, i) => {
        remember(s.group);
        keepWritten(s.group, savedScene.solids[i]!.rot);
      });
      projectors.forEach((p, i) => {
        remember(p.group);
        keepWritten(p.group, savedScene.projectors[i]!.rot);
      });
      for (const r of rooms) remember(r.corner);
      for (const p of points) remember(p.group);
      remember(seat);
      updatePlacementButton();
      dirty.look = dirty.projection = dirty.details = false;
      renderStatus();
    },
    addModel(hash: string, name: string) {
      const s = addSolid({
        code: nextCode(),
        name,
        kind: "glb",
        hash,
        params: { scale: 1 },
        pos: [0, 0, 0],
      });
      markDirty("projection");
      computeCoverage();
      select({ type: "solid", solid: s });
    },
    destroy() {
      cancelAnimationFrame(raf);
      window.clearTimeout(covTimer);
      window.clearTimeout(noting);
      ro.disconnect();
      disposers.forEach((d) => d());
      gizmo?.detach();
      gizmo?.dispose();
      orbit?.dispose();
      for (const s of solids) disposeFaces(s);
      measure.dispose();
      align.dispose();
      builder.dispose();
      calibration.dispose();
      for (const p of points) disposeTag(p.tag);
      atlas.depthTexture?.dispose();
      atlas.dispose();
      patterns.dispose();
      disposeObject(scene);
      renderer?.dispose();
      renderer?.forceContextLoss();
      panelRenderer?.dispose();
      panelRenderer?.forceContextLoss();
      canvas?.remove();
      panelRenderer?.domElement.remove();
      pvOverlay.remove();
      delete root.dataset.ready;
    },
  };
}
