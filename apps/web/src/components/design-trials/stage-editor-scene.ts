/**
 * ステージエディタの案 C (3D) の見本の中身 (#967 / 面の Issue は #906、ADR 0150)。
 *
 * ステージは物理的な空間の模型で、立体の面がそのまま投影面になる。プロジェクタの光は面を
 * またいで部分的に当たり、手前の物の影・像の外・裏には当たらない。この見本は次を動かす。
 *
 * - 3D のビュー: 光の当たり方を、深度の地図 (プロジェクタごとに 1 枚) で影まで描く
 * - 面ごとの当たり方: どのプロジェクタから面積の何 % 当たるかを、面の上に打った点から
 *   プロジェクタへの光線で数える (CPU)。WebGL が使えない端末でも数は出る
 * - プロジェクタから見た像: 出力 1 枚の中で、面がどこに入りどこで切れるか
 *
 * `stage-editor.astro` が、試しが画面に近づいたときにだけ読み込む (three.js をほかのページに
 * 配らない)。選んだ案を実装する PR で、`stage-editor.astro` と一緒に消す (ADR 0114)。
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

/** 見本で同時に置けるプロジェクタの数 (描画の都合)。本番の上限は 16 (#906)。 */
const MAX_PROJECTORS = 4;
const NEAR = 0.05;
const FAR = 40;
const deg = THREE.MathUtils.degToRad;
const toDeg = THREE.MathUtils.radToDeg;

export type SceneName = "edit" | "first";

export interface StageEditorHandle {
  destroy(): void;
}

type Vec3 = [number, number, number];
type SolidKind = "box" | "prism" | "ico" | "plane";

interface SolidDef {
  code: string;
  name: string;
  kind: SolidKind;
  params: Record<string, number>;
  pos: Vec3;
  rot?: Vec3;
  room?: boolean;
  floorTone?: boolean;
}

interface ProjectorDef {
  pos: Vec3;
  target: Vec3;
  width: number;
  height: number;
  throwRatio: number;
  mount: string;
}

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
  code: string;
  label: string;
  solid: Solid;
  pts: THREE.Vector3[];
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  line: THREE.LineLoop;
  area: number;
  samples: THREE.Vector3[];
  weights: number[];
  normal: THREE.Vector3;
  idColor: THREE.Color;
  panelMat: THREE.MeshBasicMaterial;
  hits: Hit[];
}

interface Solid {
  id: string;
  code: string;
  name: string;
  kind: SolidKind;
  room: boolean;
  floorTone: boolean;
  params: Record<string, number>;
  group: THREE.Group;
  faces: Face[];
}

interface Projector {
  id: string;
  n: number;
  colorVar: string;
  width: number;
  height: number;
  throwRatio: number;
  shiftV: number;
  mount: string;
  cam: THREE.PerspectiveCamera;
  group: THREE.Group;
  pickables: THREE.Object3D[];
  beam: THREE.LineSegments;
  frame: THREE.LineLoop;
  rt: THREE.WebGLRenderTarget | null;
  tex: THREE.CanvasTexture | null;
  faceCount: number;
  partialCount: number;
}

type Selection =
  | { type: "solid"; solid: Solid }
  | { type: "face"; face: Face }
  | { type: "projector"; projector: Projector }
  | { type: "seat" }
  | null;

/** プロジェクタの色は、意味の色のうち重なり (`--fg`) と映らない (`--danger`) を避けて選ぶ。 */
const PROJECTOR_COLOR_VARS = ["--accent", "--info", "--warn", "--ok"];

const FACE_NAME: Record<string, string> = {
  前: "正面",
  上: "上面",
  左: "左面",
  右: "右面",
  後: "背面",
  斜: "斜面",
};

const SCENES: Record<
  SceneName,
  { solids: SolidDef[]; projectors: ProjectorDef[] }
> = {
  edit: {
    solids: [
      room("奥", "奥の壁", { w: 8, h: 3 }, [0, 1.5, -3]),
      room("左", "左の壁", { w: 6, h: 3 }, [-4, 1.5, 0], [0, 90, 0]),
      room("床", "床", { w: 8, h: 6 }, [0, 0, 0], [-90, 0, 0], true),
      solid(
        "A",
        "大きい箱",
        "box",
        { w: 1.2, h: 1.2, d: 1.2 },
        [-0.75, 0.6, -1.75]
      ),
      solid(
        "B",
        "上の箱",
        "box",
        { w: 0.7, h: 0.7, d: 0.7 },
        [-0.6, 1.55, -1.85],
        [0, 24, 0]
      ),
      solid(
        "C",
        "小さい箱",
        "box",
        { w: 0.8, h: 0.8, d: 0.8 },
        [0.75, 0.4, -1.3],
        [0, -28, 0]
      ),
      solid("D", "柱", "box", { w: 0.4, h: 2.2, d: 0.4 }, [1.8, 1.1, -2.35]),
      solid(
        "E",
        "斜面",
        "prism",
        { w: 1.4, h: 0.8, d: 1.1 },
        [-2.35, 0.4, -2.0],
        [0, 18, 0]
      ),
      solid(
        "F",
        "多面体",
        "ico",
        { r: 0.42 },
        [0.75, 0.8 + 0.42 * 0.851, -1.3],
        [0, 12, 0]
      ),
    ],
    projectors: [
      {
        pos: [-2.3, 2.85, 2.3],
        target: [-0.45, 0.95, -1.9],
        width: 1920,
        height: 1080,
        throwRatio: 1.15,
        mount: "天井・左前",
      },
      {
        pos: [2.5, 2.85, 2.1],
        target: [0.35, 0.95, -1.9],
        width: 1920,
        height: 1080,
        throwRatio: 1.15,
        mount: "天井・右前",
      },
      {
        pos: [-0.2, 2.95, 0.5],
        target: [-0.2, 0, -0.45],
        width: 1280,
        height: 800,
        throwRatio: 0.75,
        mount: "天井・真上 (床用)",
      },
    ],
  },
  first: {
    solids: [
      room("奥", "奥の壁", { w: 8, h: 3 }, [0, 1.5, -3]),
      room("左", "左の壁", { w: 6, h: 3 }, [-4, 1.5, 0], [0, 90, 0]),
      room("床", "床", { w: 8, h: 6 }, [0, 0, 0], [-90, 0, 0], true),
    ],
    projectors: [
      {
        pos: [0, 2.85, 2.4],
        target: [0, 1.5, -3],
        width: 1920,
        height: 1080,
        throwRatio: 1.3,
        mount: "天井・正面",
      },
    ],
  },
};

function room(
  code: string,
  name: string,
  params: Record<string, number>,
  pos: Vec3,
  rot?: Vec3,
  floorTone = false
): SolidDef {
  return { code, name, kind: "plane", params, pos, rot, room: true, floorTone };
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

const esc = (s: string) =>
  s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c
  );
const pct = (x: number) =>
  x >= 0.995 ? "100" : x < 0.01 ? "<1" : String(Math.round(x * 100));
const fmt = (x: number, d = 2) => x.toFixed(d);
const lit = (h: Hit | undefined) => !!h && h.frac > 0.005;

const VERT = /* glsl */ `
  varying vec3 vW; varying vec3 vN;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vW = w.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const FRAG = /* glsl */ `
  uniform int uMode; uniform vec3 uBase; uniform vec3 uFaceColor; uniform float uSel; uniform float uTime;
  uniform float uOn[4]; uniform mat4 uPM[4]; uniform vec3 uPP[4]; uniform vec3 uPC[4];
  uniform sampler2D uD0; uniform sampler2D uD1; uniform sampler2D uD2; uniform sampler2D uD3;
  uniform sampler2D uT0; uniform sampler2D uT1; uniform sampler2D uT2; uniform sampler2D uT3;
  uniform float uNear; uniform float uFar;
  uniform vec3 uNone; uniform vec3 uOver; uniform vec3 uSelColor;
  varying vec3 vW; varying vec3 vN;

  float lin(float z) { float n = z * 2.0 - 1.0; return (2.0 * uNear * uFar) / (uFar + uNear - n * (uFar - uNear)); }

  float lit(sampler2D D, mat4 M, vec3 P, vec3 n, out vec2 uv, out float facing) {
    vec3 L = normalize(P - vW);
    facing = dot(n, L);
    uv = vec2(0.0);
    if (facing <= 0.02) return 0.0;
    vec4 c = M * vec4(vW, 1.0);
    if (c.w <= 0.0) return 0.0;
    vec3 ndc = c.xyz / c.w;
    if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) return 0.0;
    uv = ndc.xy * 0.5 + 0.5;
    float stored = lin(texture2D(D, uv).r);
    float here = lin(ndc.z * 0.5 + 0.5);
    return here <= stored + 0.03 + 0.02 * here ? 1.0 : 0.0;
  }

  void main() {
    vec3 n = normalize(vN);
    float shade = 0.6 + 0.4 * max(dot(n, normalize(vec3(0.35, 0.85, 0.45))), 0.0);
    vec3 base = uBase * shade;
    float cnt = 0.0; vec3 sum = vec3(0.0); vec3 one = vec3(0.0);
    vec2 uv; float f; float v;
    if (uOn[0] > 0.5) { v = lit(uD0, uPM[0], uPP[0], n, uv, f); if (v > 0.5) { cnt += 1.0; sum += texture2D(uT0, uv).rgb * (0.35 + 0.65 * f); one = uPC[0]; } }
    if (uOn[1] > 0.5) { v = lit(uD1, uPM[1], uPP[1], n, uv, f); if (v > 0.5) { cnt += 1.0; sum += texture2D(uT1, uv).rgb * (0.35 + 0.65 * f); one = uPC[1]; } }
    if (uOn[2] > 0.5) { v = lit(uD2, uPM[2], uPP[2], n, uv, f); if (v > 0.5) { cnt += 1.0; sum += texture2D(uT2, uv).rgb * (0.35 + 0.65 * f); one = uPC[2]; } }
    if (uOn[3] > 0.5) { v = lit(uD3, uPM[3], uPP[3], n, uv, f); if (v > 0.5) { cnt += 1.0; sum += texture2D(uT3, uv).rgb * (0.35 + 0.65 * f); one = uPC[3]; } }

    vec3 col;
    if (uMode == 0) {
      col = base * 0.42 + sum;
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
  sceneName: SceneName
): StageEditorHandle {
  const part = <T extends HTMLElement = HTMLElement>(name: string) => {
    const el = root.querySelector<T>(`[data-part="${name}"]`);
    if (!el) throw new Error(`stage editor: [data-part="${name}"] が無い`);
    return el;
  };
  const viewport = part("viewport");
  const treeEl = part("tree");
  const insEl = part("inspector");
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
    canvas.setAttribute(
      "aria-label",
      "ステージの 3D のビュー。シーンの一覧からも同じ物を選べる"
    );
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
  const orbit = canvas ? new OrbitControls(camera, canvas) : null;
  if (orbit) {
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
  const shared = {
    uMode: { value: 0 },
    uOn: { value: [0, 0, 0, 0] },
    uPM: { value: [0, 1, 2, 3].map(() => new THREE.Matrix4()) },
    uPP: { value: [0, 1, 2, 3].map(() => new THREE.Vector3()) },
    uPC: { value: [0, 1, 2, 3].map(() => new THREE.Color()) },
    uD0: { value: null as THREE.Texture | null },
    uD1: { value: null as THREE.Texture | null },
    uD2: { value: null as THREE.Texture | null },
    uD3: { value: null as THREE.Texture | null },
    uT0: { value: null as THREE.Texture | null },
    uT1: { value: null as THREE.Texture | null },
    uT2: { value: null as THREE.Texture | null },
    uT3: { value: null as THREE.Texture | null },
    uNear: { value: NEAR },
    uFar: { value: FAR },
    uTime: { value: 0 },
    uNone: { value: colorOf("--danger") },
    uOver: { value: colorOf("--paper") },
    uSelColor: { value: colorOf("--accent") },
  };
  const depthSlots = [shared.uD0, shared.uD1, shared.uD2, shared.uD3];
  const texSlots = [shared.uT0, shared.uT1, shared.uT2, shared.uT3];

  const plaster = colorOf("--paper");
  const floorColor = plaster.clone().multiplyScalar(0.55);
  function faceMaterial(base: THREE.Color) {
    return new THREE.ShaderMaterial({
      uniforms: {
        ...shared,
        uBase: { value: base.clone() },
        uFaceColor: { value: new THREE.Color() },
        uSel: { value: 0 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.FrontSide,
    });
  }
  const depthMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    side: THREE.FrontSide,
  });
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
  let faces: Face[] = [];
  let seq = 0;
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  function polygons(s: Solid): [string, THREE.Vector3[]][] {
    const p = s.params;
    const P = (k: string) => p[k] ?? 0;
    if (s.kind === "box" || s.kind === "prism") {
      const hx = P("w") / 2,
        hy = P("h") / 2,
        hz = P("d") / 2;
      const back: [string, THREE.Vector3[]] = [
        "後",
        [v(hx, -hy, -hz), v(-hx, -hy, -hz), v(-hx, hy, -hz), v(hx, hy, -hz)],
      ];
      if (s.kind === "box") {
        return [
          [
            "前",
            [v(-hx, -hy, hz), v(hx, -hy, hz), v(hx, hy, hz), v(-hx, hy, hz)],
          ],
          [
            "上",
            [v(-hx, hy, hz), v(hx, hy, hz), v(hx, hy, -hz), v(-hx, hy, -hz)],
          ],
          [
            "左",
            [
              v(-hx, -hy, -hz),
              v(-hx, -hy, hz),
              v(-hx, hy, hz),
              v(-hx, hy, -hz),
            ],
          ],
          [
            "右",
            [v(hx, -hy, hz), v(hx, -hy, -hz), v(hx, hy, -hz), v(hx, hy, hz)],
          ],
          back,
        ];
      }
      return [
        [
          "斜",
          [v(-hx, -hy, hz), v(hx, -hy, hz), v(hx, hy, -hz), v(-hx, hy, -hz)],
        ],
        ["左", [v(-hx, -hy, -hz), v(-hx, -hy, hz), v(-hx, hy, -hz)]],
        ["右", [v(hx, -hy, hz), v(hx, -hy, -hz), v(hx, hy, -hz)]],
        back,
      ];
    }
    if (s.kind === "ico") {
      const g = new THREE.IcosahedronGeometry(P("r"), 0);
      const a = g.getAttribute("position");
      const out: [string, THREE.Vector3[]][] = [];
      for (let i = 0; i < a.count; i += 3) {
        out.push([
          String(i / 3 + 1),
          [0, 1, 2].map((k) => v(a.getX(i + k), a.getY(i + k), a.getZ(i + k))),
        ]);
      }
      g.dispose();
      return out;
    }
    const hw = P("w") / 2,
      hh = P("h") / 2;
    return [["", [v(-hw, -hh, 0), v(hw, -hh, 0), v(hw, hh, 0), v(-hw, hh, 0)]]];
  }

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
    const n = Math.max(3, Math.min(16, Math.ceil(Math.sqrt(area) * 7)));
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
    s.faces = [];
  }

  function buildFaces(s: Solid) {
    disposeFaces(s);
    const idx0 = solids.indexOf(s);
    polygons(s).forEach(([key, pts], idx) => {
      const tris: THREE.Vector3[] = [];
      for (let i = 1; i < pts.length - 1; i++)
        tris.push(pts[0]!, pts[i]!, pts[i + 1]!);
      const geo = new THREE.BufferGeometry().setFromPoints(tris);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(
        geo,
        faceMaterial(s.floorTone ? floorColor : plaster)
      );
      mesh.layers.enable(1);
      mesh.layers.enable(2);
      const line = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(pts),
        lineMatMain
      );
      line.layers.enable(2);
      s.group.add(mesh, line);
      let area = 0;
      const samples: THREE.Vector3[] = [],
        weights: number[] = [];
      for (let i = 1; i < pts.length - 1; i++) {
        area += triArea(pts[0]!, pts[i]!, pts[i + 1]!);
        sampleTriangle(pts[0]!, pts[i]!, pts[i + 1]!, samples, weights);
      }
      const idColor = new THREE.Color().setHSL(
        ((((idx0 * 7 + idx + 1) * 0.6180339) % 1) + 1) % 1,
        0.55,
        0.58
      );
      const face: Face = {
        id: `${s.id}:${idx}`,
        code: s.kind === "plane" ? s.code : s.code + key,
        label:
          s.kind === "plane"
            ? ""
            : s.kind === "ico"
              ? `面 ${key}`
              : (FACE_NAME[key] ?? key),
        solid: s,
        pts,
        mesh,
        line,
        area,
        samples,
        weights,
        normal: new THREE.Vector3()
          .subVectors(pts[1]!, pts[0]!)
          .cross(new THREE.Vector3().subVectors(pts[2]!, pts[0]!))
          .normalize(),
        idColor,
        panelMat: new THREE.MeshBasicMaterial({ color: idColor.clone() }),
        hits: [],
      };
      mesh.material.uniforms.uFaceColor!.value.copy(idColor);
      mesh.userData.face = face;
      s.faces.push(face);
    });
  }

  function addSolid(def: SolidDef) {
    const s: Solid = {
      id: `s${++seq}`,
      code: def.code,
      name: def.name,
      kind: def.kind,
      room: !!def.room,
      floorTone: !!def.floorTone,
      params: { ...def.params },
      group: new THREE.Group(),
      faces: [],
    };
    s.group.position.set(...def.pos);
    if (def.rot)
      s.group.rotation.set(
        deg(def.rot[0]),
        deg(def.rot[1]),
        deg(def.rot[2]),
        "YXZ"
      );
    s.group.userData.solid = s;
    scene.add(s.group);
    solids.push(s);
    buildFaces(s);
    faces = solids.flatMap((x) => x.faces);
    return s;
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
    seat.position.set(0.3, 0, 2.2);
    scene.add(seat);
  }

  /* ---------- projectors ---------- */
  const projectors: Projector[] = [];

  function patternTexture(p: Projector) {
    const W = 1024,
      H = Math.round((1024 * p.height) / p.width);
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
      const step = W / 16;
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
      g.arc(W / 2, H / 2, H * 0.28, 0, Math.PI * 2);
      g.stroke();
      g.beginPath();
      g.moveTo(W / 2 - 40, H / 2);
      g.lineTo(W / 2 + 40, H / 2);
      g.moveTo(W / 2, H / 2 - 40);
      g.lineTo(W / 2, H / 2 + 40);
      g.stroke();
      g.fillStyle = token("--paper");
      g.font = `700 ${Math.round(H * 0.26)}px system-ui, sans-serif`;
      g.textAlign = "left";
      g.textBaseline = "top";
      g.fillText(String(p.n), 40, 30);
      g.font = `600 ${Math.round(H * 0.06)}px system-ui, sans-serif`;
      g.textBaseline = "bottom";
      g.fillText(`出力 ${p.n} · ${p.width}×${p.height}`, 40, H - 30);
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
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
    p.rt?.depthTexture?.dispose();
    p.rt?.dispose();
    p.tex?.dispose();
    const W = 1024,
      H = Math.round((1024 * p.height) / p.width);
    const rt = new THREE.WebGLRenderTarget(W, H);
    rt.depthTexture = new THREE.DepthTexture(W, H);
    rt.depthTexture.type = THREE.UnsignedIntType;
    p.rt = rt;
    p.tex = patternTexture(p);
  }

  function addProjector(def: ProjectorDef) {
    const n = projectors.length + 1;
    const colorVar =
      PROJECTOR_COLOR_VARS[(n - 1) % PROJECTOR_COLOR_VARS.length] ?? "--accent";
    const color = colorOf(colorVar);
    const p: Projector = {
      id: `p${n}`,
      n,
      colorVar,
      width: def.width,
      height: def.height,
      throwRatio: def.throwRatio,
      shiftV: 0,
      mount: def.mount,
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
      rt: null,
      tex: null,
      faceCount: 0,
      partialCount: 0,
    };
    p.cam.layers.set(1);
    p.group.position.set(...def.pos);
    const dir = new THREE.Vector3(...def.target).sub(p.group.position);
    p.group.rotation.set(
      Math.atan2(dir.y, Math.hypot(dir.x, dir.z)),
      Math.atan2(-dir.x, -dir.z),
      0,
      "YXZ"
    );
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

  for (const def of SCENES[sceneName].solids) addSolid(def);
  for (const def of SCENES[sceneName].projectors) addProjector(def);

  /* ---------- beams: end on the surfaces they hit ---------- */
  const ray = new THREE.Raycaster();
  ray.layers.set(1);
  const faceMeshes = () => faces.map((f) => f.mesh);

  function updateBeam(p: Projector) {
    updateCamera(p);
    const meshes = faceMeshes();
    const o = p.cam.position;
    const hit = (x: number, y: number) => {
      const d = new THREE.Vector3(x, y, 0.5)
        .unproject(p.cam)
        .sub(o)
        .normalize();
      ray.set(o, d);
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
    for (const q of loop)
      q.add(
        new THREE.Vector3().subVectors(o, q).normalize().multiplyScalar(0.01)
      );
    p.frame.geometry.dispose();
    p.frame.geometry = new THREE.BufferGeometry().setFromPoints(loop);
  }

  /* ---------- coverage: area weighted, on the CPU ---------- */
  const covRay = new THREE.Raycaster();
  covRay.layers.set(1);
  function computeCoverage() {
    scene.updateMatrixWorld(true);
    const meshes = faceMeshes();
    const L = new THREE.Vector3(),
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
      nW.copy(f.normal).transformDirection(m);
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
          const facing = nW.dot(L);
          if (facing <= 0.02) return;
          local.copy(s).applyMatrix4(p.cam.matrixWorldInverse);
          if (local.z >= 0) return;
          ndc.copy(s).applyMatrix4(pm);
          if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) return;
          covRay.set(o, local.subVectors(s, o).normalize());
          covRay.near = 0;
          covRay.far = dist - 0.02;
          if (covRay.intersectObjects(meshes, false).length) return;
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
  const dirty = { projection: false, look: false };
  let version = sceneName === "edit" ? 4 : 0;
  const expanded = new Set<string>(["A"]);
  let panelProjector = 0;
  let viewName = "all";

  /* ---------- gizmo ---------- */
  const gizmo = canvas ? new TransformControls(camera, canvas) : null;
  const gizmoHelper = gizmo?.getHelper() ?? null;
  if (gizmo && gizmoHelper) {
    scene.add(gizmoHelper);
    gizmo.setSize(0.8);
    gizmo.addEventListener("dragging-changed", (e) => {
      if (orbit) orbit.enabled = !e.value;
      if (!e.value) scheduleCoverage(0);
    });
    gizmo.addEventListener("objectChange", () => {
      const t = gizmo.object;
      if (!t) return;
      if (t === seat) {
        markDirty("look");
        renderInspectorValues();
        return;
      }
      if (t.userData.solid && gizmo.getMode() === "translate")
        t.position.y = Math.max(t.position.y, 0);
      if (t.userData.projector) updateBeam(t.userData.projector as Projector);
      markDirty("projection");
      scheduleCoverage(120);
      renderInspectorValues();
    });
  }

  function setGizmoMode(m: "translate" | "rotate") {
    if (!gizmo) return;
    gizmo.setMode(m);
    const onSolid = !!gizmo.object?.userData.solid;
    gizmo.showX = !(m === "rotate" && onSolid);
    gizmo.showZ = !(m === "rotate" && onSolid);
    gizmo.showY = true;
    root
      .querySelectorAll<HTMLElement>("[data-gizmo]")
      .forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.gizmo === m))
      );
  }

  function select(next: Selection) {
    sel = next;
    for (const f of faces) {
      const s = !sel
        ? 0
        : sel.type === "face"
          ? sel.face === f
            ? 2
            : 0
          : sel.type === "solid"
            ? sel.solid === f.solid
              ? 1
              : 0
            : 0;
      f.mesh.material.uniforms.uSel!.value = s;
      f.line.material = s === 2 ? lineMatSel : lineMatMain;
      f.line.renderOrder = s === 2 ? 5 : 0;
    }
    gizmo?.detach();
    const gm = part("gizmo-modes");
    gm.hidden = true;
    if (gizmo) {
      if (sel?.type === "solid" && !sel.solid.room) {
        gizmo.attach(sel.solid.group);
        gm.hidden = false;
      } else if (sel?.type === "projector") {
        gizmo.attach(sel.projector.group);
        gm.hidden = false;
      } else if (sel?.type === "seat") {
        gizmo.attach(seat);
      }
      setGizmoMode(gizmo.getMode() === "rotate" ? "rotate" : "translate");
    }
    if (sel?.type === "projector")
      panelProjector = projectors.indexOf(sel.projector);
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
    renderTree();
    renderInspector();
    renderPanelChrome();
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
      const h = pickRay.intersectObjects(
        [
          ...projectors.flatMap((p) => p.pickables),
          ...seat.children,
          ...faceMeshes(),
        ],
        false
      )[0];
      if (!h) return select(null);
      const o = h.object;
      if (o.userData.projector)
        return select({
          type: "projector",
          projector: o.userData.projector as Projector,
        });
      if (seat.children.includes(o)) return select({ type: "seat" });
      const f = o.userData.face as Face;
      if (f.solid.room) return select({ type: "face", face: f });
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
    const t = e.target as HTMLElement;
    if (t.closest("input, select, textarea")) return;
    if (e.key === "Escape" && sel) {
      select(null);
      return;
    }
    if (e.key === "w" || e.key === "W") setGizmoMode("translate");
    if (e.key === "e" || e.key === "E") setGizmoMode("rotate");
    if ((e.key === "Delete" || e.key === "Backspace") && sel) {
      if (sel.type === "solid" && !sel.solid.room) removeSolid(sel.solid);
      else if (sel.type === "projector" && projectors.length > 1)
        removeProjector(sel.projector);
      else return;
      e.preventDefault();
    }
  });

  function removeSolid(s: Solid) {
    disposeFaces(s);
    scene.remove(s.group);
    solids.splice(solids.indexOf(s), 1);
    faces = solids.flatMap((x) => x.faces);
    markDirty("projection");
    select(null);
    scheduleCoverage(0);
  }

  function removeProjector(p: Projector) {
    scene.remove(p.group, p.beam, p.frame);
    disposeObject(p.group);
    disposeObject(p.beam);
    disposeObject(p.frame);
    p.rt?.depthTexture?.dispose();
    p.rt?.dispose();
    p.tex?.dispose();
    projectors.splice(projectors.indexOf(p), 1);
    panelProjector = 0;
    markDirty("projection");
    select(null);
    scheduleCoverage(0);
  }

  /* ---------- status and save ---------- */
  function markDirty(kind: "projection" | "look") {
    dirty[kind] = true;
    renderStatus();
  }
  function renderStatus() {
    part("version").textContent = version
      ? `版 ${version}`
      : "まだ保存していない";
    if (!version) {
      statusEl.textContent = "保存すると版 1 のステージになる";
    } else if (dirty.projection) {
      statusEl.textContent = `投影に効く変更があります。保存すると版 ${version + 1} になる`;
    } else if (dirty.look) {
      statusEl.textContent =
        "見た目だけの変更 (客席の目安など)。保存しても版は進まない";
    } else {
      statusEl.textContent = `保存済み · 版 ${version}`;
    }
    statusEl.dataset.dirty = dirty.projection
      ? "projection"
      : dirty.look
        ? "look"
        : "";
  }
  const saveBtn = root.querySelector<HTMLButtonElement>(
    '[data-control="save"]'
  );
  if (saveBtn) {
    on(saveBtn, "click", () => {
      if (!version || dirty.projection) version++;
      dirty.projection = false;
      dirty.look = false;
      renderStatus();
    });
  }

  /* ---------- outliner ---------- */
  function chips(f: Face) {
    const hits = f.hits.map((h, i) => ({ h, i })).filter(({ h }) => lit(h));
    if (!hits.length)
      return `<span class="se-chip se-chip-none">映らない</span>`;
    return hits
      .map(({ h, i }) => {
        const p = projectors[i]!;
        return `<span class="se-chip" data-projector="${p.n}" style="--se-c: var(${p.colorVar})" title="プロジェクタ ${p.n} から ${pct(h.frac)}%">${p.n}·${pct(h.frac)}</span>`;
      })
      .join("");
  }

  function solidChips(s: Solid) {
    const n = s.faces.filter((f) => f.hits.some(lit)).length;
    const dark = s.faces.length - n;
    return (
      `<span class="se-chip se-chip-sum">${n}/${s.faces.length}</span>` +
      (dark ? `<span class="se-chip se-chip-none">${dark}</span>` : "")
    );
  }

  function renderTree() {
    const scroll = treeEl.scrollTop;
    const isSel = (test: (s: NonNullable<Selection>) => boolean) =>
      String(!!sel && test(sel));
    const row = (
      attrs: string,
      selected: string,
      tw: string,
      code: string,
      name: string,
      chipHtml: string,
      extra = ""
    ) =>
      `<li><button class="se-row${extra}" type="button" ${attrs} aria-pressed="${selected}"><span class="se-tw" aria-hidden="true">${tw}</span><code>${esc(code)}</code><span class="se-nm">${name}</span><span class="se-chips">${chipHtml}</span></button></li>`;
    let h = `<h5>立体と面 <small>投影に効く · 変えると版が進む</small></h5><ul>`;
    for (const s of solids) {
      if (s.kind === "plane") {
        const f = s.faces[0]!;
        const attrs = s.room
          ? `data-face="${f.id}" data-code="${esc(f.code)}"`
          : `data-solid="${s.id}" data-code="${esc(s.code)}"`;
        h += row(
          attrs,
          isSel(
            (x) =>
              (x.type === "face" && x.face === f) ||
              (x.type === "solid" && x.solid === s)
          ),
          "",
          s.code,
          esc(s.name),
          chips(f)
        );
        continue;
      }
      const open = expanded.has(s.code);
      h += row(
        `data-solid="${s.id}" data-code="${esc(s.code)}" aria-expanded="${open}"`,
        isSel((x) => x.type === "solid" && x.solid === s),
        `<span data-toggle="${esc(s.code)}">${open ? "▾" : "▸"}</span>`,
        s.code,
        `${esc(s.name)} <span class="se-muted">${s.faces.length} 面</span>`,
        solidChips(s)
      );
      if (open) {
        for (const f of s.faces) {
          h += row(
            `data-face="${f.id}" data-code="${esc(f.code)}"`,
            isSel((x) => x.type === "face" && x.face === f),
            "",
            f.code,
            esc(f.label),
            chips(f),
            " se-row-face"
          );
        }
      }
    }
    h += `</ul><h5>プロジェクタ <small>1 台 = 出力 1 つ · 投影に効く</small></h5><ul>`;
    for (const p of projectors) {
      h += row(
        `data-projector="${p.id}" data-code="PJ${p.n}"`,
        isSel((x) => x.type === "projector" && x.projector === p),
        "",
        `PJ ${p.n}`,
        `<span class="se-swatch" style="--se-c: var(${p.colorVar})"></span>${p.width}×${p.height}`,
        `<span class="se-chip se-chip-sum" title="当たる面の数">${p.faceCount} 面</span>`
      );
    }
    h += `</ul><h5>見た目 <small>変えても版は進まない</small></h5><ul>`;
    h += row(
      `data-seat data-code="客"`,
      isSel((x) => x.type === "seat"),
      "",
      "客",
      "客席の目安",
      ""
    );
    h += "</ul>";
    treeEl.innerHTML = h;
    treeEl.scrollTop = scroll;
    renderSummary();
  }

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
    } else if (b.dataset.face) {
      const f = faces.find((x) => x.id === b.dataset.face);
      if (f) select({ type: "face", face: f });
    } else if (b.dataset.projector) {
      const p = projectors.find((x) => x.id === b.dataset.projector);
      if (p) select({ type: "projector", projector: p });
    } else if (b.hasAttribute("data-seat")) {
      select({ type: "seat" });
    }
    root
      .querySelector<HTMLElement>(
        `.se-row[data-code="${CSS.escape(b.dataset.code ?? "")}"]`
      )
      ?.focus();
  });

  function renderSummary() {
    let one = 0,
      many = 0,
      none = 0,
      partial = 0;
    for (const f of faces) {
      const hits = f.hits.filter(lit);
      if (!hits.length) none++;
      else if (hits.length === 1) one++;
      else many++;
      if (hits.length && Math.max(...hits.map((h) => h.frac)) < 0.97) partial++;
    }
    part("facecount").textContent = `投影面 ${faces.length}`;
    part("summary").innerHTML =
      `<span data-kind="one"><i class="se-key se-key-one"></i>1 台から ${one}</span>` +
      `<span data-kind="many"><i class="se-key se-key-many"></i>重なる ${many}</span>` +
      `<span data-kind="none"><i class="se-key se-key-none"></i>映らない ${none}</span>` +
      `<span data-kind="partial">一部だけ ${partial}</span>`;
  }

  /* ---------- inspector ---------- */
  const num = (k: string, label: string, val: string, step = 0.05) =>
    `<label><span>${label}</span><input class="field field-dense" type="number" step="${step}" data-k="${k}" value="${val}" autocomplete="off"></label>`;

  function renderInspector() {
    const head = (kind: string) =>
      `<div class="se-col-head"><h5>選んだ物</h5><span>${kind}</span></div>`;
    if (!sel) {
      insEl.innerHTML = `${head("なし")}<div class="se-ins">
        <p class="se-muted">3D のビューかシーンの一覧で、立体・面・プロジェクタを選ぶ。</p>
        <p class="se-callout">一覧の数字は「プロジェクタの番号 · 投影面の何 % に光が届くか」。プロジェクタ 1 台の像は面をまたいで当たり、手前の物の影になる所には届かない。</p>
        <p class="se-muted">立体を足すと、それぞれの面がそのまま投影面になる。面に作品のどこを映すかは Cast で決める。</p>
      </div>`;
      return;
    }
    if (sel.type === "seat") {
      insEl.innerHTML = `${head("見た目")}<div class="se-ins"><h6>客席の目安</h6><span class="se-tag">見た目 · 版は進まない</span><p class="se-muted">「客席」の視点の位置。動かしても投影は変わらない。</p><div class="se-grp"><span>位置 (m)</span><div class="se-r3">${num("px", "X", fmt(seat.position.x))}${num("py", "Y", fmt(seat.position.y))}${num("pz", "Z", fmt(seat.position.z))}</div></div></div>`;
      return;
    }
    if (sel.type === "solid") {
      const s = sel.solid,
        g = s.group;
      const P = (k: string) => fmt(s.params[k] ?? 0);
      const size =
        s.kind === "ico"
          ? `<div class="se-grp"><span>大きさ (m)</span><div class="se-r3">${num("r", "半径", P("r"))}</div></div>`
          : s.kind === "plane"
            ? `<div class="se-grp"><span>大きさ 幅 / 高さ (m)</span><div class="se-r3">${num("w", "W", P("w"))}${num("h", "H", P("h"))}</div></div>`
            : `<div class="se-grp"><span>大きさ 幅 / 高さ / 奥行き (m)</span><div class="se-r3">${num("w", "W", P("w"))}${num("h", "H", P("h"))}${num("d", "D", P("d"))}</div></div>`;
      const dark = s.faces.filter((f) => !f.hits.some(lit));
      insEl.innerHTML = `${head(`立体 · ${s.faces.length} 面`)}<div class="se-ins">
        <h6><code>${esc(s.code)}</code>${esc(s.name)}</h6><span class="se-tag se-tag-projection">投影に効く · 変えると版が進む</span>
        <div class="se-grp"><span>中心の位置 (m)</span><div class="se-r3">${num("px", "X", fmt(g.position.x))}${num("py", "Y", fmt(g.position.y))}${num("pz", "Z", fmt(g.position.z))}</div></div>
        ${size}
        <div class="se-grp"><span>向き (°)</span><div class="se-r3">${num("ry", "Y", fmt(toDeg(g.rotation.y), 0), 5)}</div></div>
        <p class="se-muted">面 ${s.faces.length} のうち ${s.faces.length - dark.length} に光が届く。${s.kind === "plane" ? "" : "ビューでもう一度押すと面を選べる。"}</p>
        ${dark.length ? `<p class="se-callout se-callout-bad">映らない面: ${dark.map((f) => esc(f.code)).join("・")} (裏・影・像の外)</p>` : ""}
      </div>`;
      return;
    }
    if (sel.type === "face") {
      const f = sel.face;
      const hits = f.hits.map((h, i) => ({ h, i })).filter(({ h }) => lit(h));
      const total = Math.min(
        1,
        hits.reduce((a, { h }) => a + h.frac, 0)
      );
      const lis = projectors
        .map((p, i) => {
          const h = f.hits[i];
          const ok = lit(h);
          return `<li data-projector="${p.n}" style="--se-c: var(${p.colorVar})"><span class="se-hit-name">PJ ${p.n}</span><span class="se-bar-track"><span class="se-bar-fill" style="inline-size:${Math.round((h?.frac ?? 0) * 100)}%"></span></span><span class="se-hit-pct">${ok && h ? `${pct(h.frac)}%` : "—"}</span>${ok && h ? `<small>約 ${Math.round(h.ppm)} px/m (1 cm に ${fmt(h.ppm / 100, 1)} px)</small>` : ""}</li>`;
        })
        .join("");
      let note: string;
      const first = hits[0];
      if (!first)
        note = `<p class="se-callout se-callout-bad">どのプロジェクタからも光が届かない。プロジェクタを動かすか足すと映る。</p>`;
      else if (hits.length > 1)
        note = `<p class="se-callout">${hits.length} 台の光が重なる。どれの像を使うか、境目をぼかすかは、マッピングを作る人が Cast で決める。</p>`;
      else if (first.h.frac < 0.97)
        note = `<p class="se-callout">この投影面の ${pct(first.h.frac)}% にしか届かない (残りは影か像の外)。像の中で面が途中で切れる。</p>`;
      else
        note = `<p class="se-muted">プロジェクタ ${first.i + 1} だけで面の全体に届く。</p>`;
      const name =
        f.solid.kind === "plane"
          ? esc(f.solid.name)
          : `${esc(f.solid.name)} · ${esc(f.label)}`;
      insEl.innerHTML = `${head("投影面")}<div class="se-ins">
        <h6><code>${esc(f.code)}</code>${name}</h6>
        <p class="se-muted">面積 ${fmt(f.area)} m² · ${f.pts.length === 3 ? "三角形" : "四角形"}${f.solid.room ? "" : ` · 立体 <button type="button" class="se-link" data-up>${esc(f.solid.code)} ${esc(f.solid.name)}</button>`}</p>
        <div class="se-grp"><span>どこから光が届くか (面積の割合)</span><ul class="se-hits" data-part="hits">${lis}</ul></div>
        <p class="se-muted">合わせて ${pct(total)}% に届く</p>
        ${note}
      </div>`;
      const up = insEl.querySelector<HTMLElement>("[data-up]");
      if (up) on(up, "click", () => select({ type: "solid", solid: f.solid }));
      return;
    }
    const p = sel.projector,
      g = p.group;
    const resolutions = ["1920x1080", "1280x800", "1024x768", "3840x2160"];
    insEl.innerHTML = `${head(`プロジェクタ = 出力 ${p.n}`)}<div class="se-ins">
      <h6><span class="se-swatch" style="--se-c: var(${p.colorVar})"></span>プロジェクタ ${p.n}</h6><span class="se-tag se-tag-projection">投影に効く · 変えると版が進む</span>
      <p class="se-muted" data-part="projector-meta">${esc(p.mount)} · 当たる面 ${p.faceCount} (うち一部だけ ${p.partialCount})</p>
      <div class="se-grp"><span>解像度 (この出力の画素)</span><select class="field field-dense" data-k="res" autocomplete="off">${resolutions.map((r) => `<option ${r === `${p.width}x${p.height}` ? "selected" : ""} value="${r}">${r.replace("x", "×")}</option>`).join("")}</select></div>
      <div class="se-grp"><span>レンズの位置 (m)</span><div class="se-r3">${num("px", "X", fmt(g.position.x))}${num("py", "Y", fmt(g.position.y))}${num("pz", "Z", fmt(g.position.z))}</div></div>
      <div class="se-grp"><span>向き 左右 / 上下 / 傾き (°)</span><div class="se-r3">${num("yaw", "↔", fmt(toDeg(g.rotation.y), 1), 1)}${num("pitch", "↕", fmt(toDeg(g.rotation.x), 1), 1)}${num("roll", "⟲", fmt(toDeg(g.rotation.z), 1), 1)}</div></div>
      <div class="se-grp"><span>レンズ 投射比 / 縦のシフト</span><div class="se-r3">${num("throw", "比", fmt(p.throwRatio), 0.05)}${num("shift", "↕", fmt(p.shiftV), 0.05)}</div></div>
      <p class="se-muted">投射比 = 投射距離 ÷ 像の幅。</p>
    </div>`;
  }

  function renderInspectorValues() {
    if (!sel || sel.type === "face") return;
    const g =
      sel.type === "solid"
        ? sel.solid.group
        : sel.type === "projector"
          ? sel.projector.group
          : seat;
    const set = (k: string, val: string) => {
      const el = insEl.querySelector<HTMLInputElement>(`[data-k="${k}"]`);
      if (el && document.activeElement !== el) el.value = val;
    };
    set("px", fmt(g.position.x));
    set("py", fmt(g.position.y));
    set("pz", fmt(g.position.z));
    if (sel.type === "solid") set("ry", fmt(toDeg(g.rotation.y), 0));
    else if (sel.type === "projector") {
      set("yaw", fmt(toDeg(g.rotation.y), 1));
      set("pitch", fmt(toDeg(g.rotation.x), 1));
      set("roll", fmt(toDeg(g.rotation.z), 1));
    }
  }

  on(insEl, "change", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLInputElement>("[data-k]");
    if (!el || !sel) return;
    const k = el.dataset.k ?? "";
    const val = parseFloat(el.value);
    if (k !== "res" && !Number.isFinite(val)) return;
    if (sel.type === "solid") {
      const s = sel.solid,
        g = s.group;
      if (k === "px") g.position.x = val;
      if (k === "py") g.position.y = Math.max(0, val);
      if (k === "pz") g.position.z = val;
      if (k === "ry") g.rotation.y = deg(val);
      if (["w", "h", "d", "r"].includes(k) && val >= 0.05) {
        s.params[k] = val;
        buildFaces(s);
        faces = solids.flatMap((x) => x.faces);
        select({ type: "solid", solid: s });
      }
    } else if (sel.type === "projector") {
      const p = sel.projector,
        g = p.group;
      if (k === "px") g.position.x = val;
      if (k === "py") g.position.y = val;
      if (k === "pz") g.position.z = val;
      if (k === "yaw") g.rotation.y = deg(val);
      if (k === "pitch") g.rotation.x = deg(val);
      if (k === "roll") g.rotation.z = deg(val);
      if (k === "throw" && val >= 0.2) p.throwRatio = val;
      if (k === "shift") p.shiftV = Math.max(-1, Math.min(1, val));
      if (k === "res") {
        const [w, h] = el.value.split("x").map(Number);
        if (w && h) {
          p.width = w;
          p.height = h;
          makeTargets(p);
        }
      }
    } else if (sel.type === "seat") {
      if (k === "px") seat.position.x = val;
      if (k === "py") seat.position.y = Math.max(0, val);
      if (k === "pz") seat.position.z = val;
      markDirty("look");
      return;
    } else return;
    markDirty("projection");
    scheduleCoverage(0);
  });

  /* ---------- the projector's view ---------- */
  const pvCam = new THREE.PerspectiveCamera();

  function renderPviewButtons() {
    part("pview-tabs").innerHTML = projectors
      .map(
        (p, i) =>
          `<button type="button" data-pv="${i}" style="--se-c: var(${p.colorVar})" aria-pressed="${i === panelProjector}">出力 ${p.n}</button>`
      )
      .join("");
    part("pviews").innerHTML = projectors
      .map(
        (p, i) =>
          `<button type="button" data-view="p${i}" style="--se-c: var(${p.colorVar})" aria-pressed="${viewName === `p${i}`}" aria-label="プロジェクタ ${p.n} の視点">${p.n}</button>`
      )
      .join("");
  }
  on(part("pview-tabs"), "click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-pv]");
    if (!b) return;
    panelProjector = Number(b.dataset.pv);
    renderPanelChrome();
  });

  function renderPanelChrome() {
    renderPviewButtons();
    const p = projectors[panelProjector] ?? projectors[0];
    if (!p) return;
    const wPx = Math.max(1, pvStage.clientWidth || 300);
    const hPx = Math.max(1, Math.round((wPx * p.height) / p.width));
    panelRenderer?.setSize(wPx, hPx, false);
    pvStage.style.aspectRatio = `${p.width} / ${p.height}`;
    pvStage.style.setProperty("--se-c", `var(${p.colorVar})`);
    pvOverlay.width = wPx * 2;
    pvOverlay.height = hPx * 2;
    const pi = projectors.indexOf(p);
    const inside = faces
      .map((f) => ({ f, h: f.hits[pi] }))
      .filter(({ h }) => lit(h))
      .sort((a, b) => (b.h?.frac ?? 0) - (a.h?.frac ?? 0));
    part("pview-cap").textContent =
      `プロジェクタ ${p.n} · 面 ${inside.length} が入る (うち一部だけ ${inside.filter(({ h }) => (h?.frac ?? 0) < 0.97).length})`;
    part("pview-res").textContent = `${p.width}×${p.height}`;
    part("pview-list").innerHTML = inside
      .map(
        ({ f, h }) =>
          `<li class="${(h?.frac ?? 0) < 0.97 ? "se-part" : ""}"><span>${esc(f.code)} ${esc(f.label)}</span><span>${pct(h?.frac ?? 0)}%</span></li>`
      )
      .join("");
    drawPanelLabels();
  }

  function drawPanelLabels() {
    const p = projectors[panelProjector];
    const g = pvOverlay.getContext("2d");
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
        text: f.code,
        partial: h.frac < 0.97,
        selected,
      });
    }
    for (const [s, q] of groups)
      labels.push({
        cx: q.cx / q.w,
        cy: q.cy / q.w,
        text: `${s.code} (${s.faces.length} 面)`,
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
    ...(gizmoHelper ? [gizmoHelper] : []),
    ...projectors.flatMap((q) => [q.group, q.beam, q.frame]),
  ];

  function renderPanel() {
    const p = projectors[panelProjector];
    if (!p || !panelRenderer) return;
    updateCamera(p);
    pvCam.copy(p.cam);
    pvCam.layers.set(2);
    const mains = faces.map((f) => f.mesh.material);
    for (const f of faces) {
      const selected =
        sel?.type === "face"
          ? sel.face === f
          : sel?.type === "solid"
            ? sel.solid === f.solid
            : false;
      f.panelMat.color.copy(f.idColor).multiplyScalar(selected ? 1 : 0.42);
      (f.mesh as THREE.Mesh).material = f.panelMat;
      f.line.material = lineMatPanel;
    }
    const hide = helpers();
    const vis = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    panelRenderer.render(scene, pvCam);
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
  function setView(name: string) {
    viewName = name;
    if (name.startsWith("p")) {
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
      if (name === "seat")
        camera.position.set(seat.position.x, 1.45, seat.position.z);
      orbit?.target.set(...v0.target);
      camera.fov = 42;
    }
    camera.updateProjectionMatrix();
    orbit?.update();
    root
      .querySelectorAll<HTMLElement>(".se-views [data-view]")
      .forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.view === name))
      );
    renderPanelChrome();
  }
  on(part("views"), "click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-view]");
    if (b) setView(b.dataset.view ?? "all");
  });

  function setMode(m: number) {
    shared.uMode.value = m;
    root
      .querySelectorAll<HTMLElement>("[data-mode]")
      .forEach((b) =>
        b.setAttribute("aria-pressed", String(Number(b.dataset.mode) === m))
      );
    part("legend").hidden = m !== 1;
  }
  on(part("modes"), "click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]");
    if (b) setMode(Number(b.dataset.mode));
  });
  on(part("gizmo-modes"), "click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-gizmo]");
    if (b) setGizmoMode(b.dataset.gizmo === "rotate" ? "rotate" : "translate");
  });

  /* ---------- the shelf ---------- */
  on(part("shelf"), "click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-add]"
    );
    if (!b || b.disabled) return;
    const kind = b.dataset.add;
    if (kind === "projector") {
      if (projectors.length >= MAX_PROJECTORS) {
        statusEl.textContent = `見本は ${MAX_PROJECTORS} 台まで (本番の上限は 16 台)`;
        return;
      }
      const p = addProjector({
        pos: [0.8, 2.85, 2.6],
        target: [0, 1.2, -3],
        width: 1920,
        height: 1080,
        throwRatio: 1.4,
        mount: "新しい置き場所",
      });
      markDirty("projection");
      computeCoverage();
      updateBeam(p);
      select({ type: "projector", projector: p });
      return;
    }
    const used = new Set(solids.map((s) => s.code));
    const code =
      [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((l) => !used.has(l)) ?? "Z";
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
    const def = kind ? defs[kind] : undefined;
    if (!def) return;
    const s = addSolid(def);
    expanded.add(s.code);
    markDirty("projection");
    computeCoverage();
    projectors.forEach(updateBeam);
    select({ type: "solid", solid: s });
  });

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
        if (meta)
          meta.textContent = `${sel.projector.mount} · 当たる面 ${sel.projector.faceCount} (うち一部だけ ${sel.projector.partialCount})`;
      } else {
        renderInspector();
      }
      renderPanelChrome();
      root.dataset.coverage = String(Number(root.dataset.coverage ?? "0") + 1);
    }, ms);
  }

  function resize() {
    if (!renderer) return;
    const w = Math.max(1, viewport.clientWidth),
      h = Math.max(1, viewport.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderPanelChrome();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(viewport);
  ro.observe(pvStage);

  const timer = new THREE.Timer();
  let raf = 0;
  function frame(t: number) {
    raf = requestAnimationFrame(frame);
    if (!renderer) return;
    timer.update(t);
    shared.uTime.value = timer.getElapsed();
    orbit?.update();
    projectors.forEach((p, i) => {
      updateCamera(p);
      shared.uOn.value[i] = 1;
      shared.uPM.value[i]!.multiplyMatrices(
        p.cam.projectionMatrix,
        p.cam.matrixWorldInverse
      );
      shared.uPP.value[i]!.copy(p.cam.position);
      shared.uPC.value[i]!.copy(colorOf(p.colorVar));
      depthSlots[i]!.value = p.rt?.depthTexture ?? null;
      texSlots[i]!.value = p.tex;
    });
    for (let i = projectors.length; i < MAX_PROJECTORS; i++) {
      shared.uOn.value[i] = 0;
      depthSlots[i]!.value = projectors[0]?.rt?.depthTexture ?? null;
      texSlots[i]!.value = projectors[0]?.tex ?? null;
    }
    const hide = helpers();
    const vis = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    scene.overrideMaterial = depthMat;
    for (const p of projectors) {
      renderer.setRenderTarget(p.rt);
      renderer.clear();
      renderer.render(scene, p.cam);
    }
    scene.overrideMaterial = null;
    renderer.setRenderTarget(null);
    hide.forEach((o, i) => (o.visible = vis[i] ?? true));
    const own = viewName.startsWith("p")
      ? projectors[Number(viewName.slice(1))]
      : undefined;
    if (own) own.group.visible = false;
    if (viewName === "seat") seat.visible = false;
    renderer.render(scene, camera);
    if (own) own.group.visible = true;
    seat.visible = true;
    renderPanel();
  }

  /* ---------- boot ---------- */
  setMode(0);
  setGizmoMode("translate");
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
  raf = requestAnimationFrame(frame);

  return {
    destroy() {
      cancelAnimationFrame(raf);
      window.clearTimeout(covTimer);
      ro.disconnect();
      disposers.forEach((d) => d());
      gizmo?.detach();
      gizmo?.dispose();
      orbit?.dispose();
      for (const s of solids) disposeFaces(s);
      for (const p of projectors) {
        p.rt?.depthTexture?.dispose();
        p.rt?.dispose();
        p.tex?.dispose();
      }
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
