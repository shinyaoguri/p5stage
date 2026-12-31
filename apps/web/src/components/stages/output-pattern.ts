/**
 * 作品の代わりに、映る所へ出すサンプルの映像 (#1629・#1630・#1633 / ADR 1629)。既定は、出力ごとの色の市松と番号。
 *
 * ステージのページ・エディタ・Cast で同じ絵にするため、色・ます・番号の札と塗り方をここで決める。
 */
import * as THREE from "three";
import { MAX_OUTPUTS, type Vec3 } from "../../lib/stages/model";
import type { Venue, VenueSurface } from "../../lib/stages/venue-view";
import type { LitSpot } from "./lit-spots";
import { outputHue } from "./output-tone";

const vec = (v: Vec3) => new THREE.Vector3(...v);

export const outputColor = (index: number) =>
  new THREE.Color().setHSL(outputHue(index) / 360, 0.75, 0.6);

/** 模型の全部の点を囲む球。ますと番号の大きさの元にする。 */
export function ballOf({ mesh }: Venue): THREE.Sphere {
  return new THREE.Box3()
    .setFromArray([...mesh.points])
    .getBoundingSphere(new THREE.Sphere());
}
export const wholeOf = (ball: THREE.Sphere) => Math.max(0.01, ball.radius * 2);

/** ますは全体でそろえ、小さい面では半分ずつ細かくして、どの面でも市松に見せる。 */
export function cellOf(
  { width, height }: { width: number; height: number },
  whole: number
): number {
  // 模型を少し広げるたびに柄の大きさが変わらないよう、段を付ける。
  let cell = 2 ** (Math.round(Math.log2(whole / 14) * 2) / 2);
  const short = Math.max(whole / 1000, Math.min(width, height));
  while (cell * 2.5 > short) cell /= 2;
  return cell;
}

/** 面の座標で見た、画面の範囲 (左・上・右・下)。出力ごとに、その面に映さなければ null。 */
export function screensOn(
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

/** `screensOn` を uniform の形にする。空いた所は、何も含まない範囲になる。 */
export const screenSlots = (screens: readonly (THREE.Vector4 | null)[]) =>
  Array.from(
    { length: MAX_OUTPUTS },
    (_, i) => screens[i] ?? new THREE.Vector4()
  );

/**
 * 映る所は出力の色の市松。重なる所は、届いている出力 (`found` の先頭から `count` 個) の色を
 * 1 ますずつ交互に出す。`place` は面の中央から右と下へ数えた m。出力を調べる繰り返しは `uCount`
 * (出力の数) で打ち切る。GPU の無い端末では、残りの分も描画の重さになる。
 *
 * `uSample` が 0 でなければ、`STAGE_SAMPLES` の順の映像を出す。波紋・流れる色・走る光は会場の座標
 * `world` で、色の帯と降る光は面ごとの上下に合わせて描く。黒い所にもわずかに光を足し、映る範囲を残す。
 */
export const PATTERN_GLSL = /* glsl */ `
  uniform vec3 uTone[${MAX_OUTPUTS}];
  uniform vec4 uScreen[${MAX_OUTPUTS}];
  uniform bool uScreened;
  uniform int uCount;
  uniform float uCell;
  uniform int uSample;
  uniform float uTime;
  uniform vec3 uMiddle;
  uniform float uWhole;

  bool screenAt(int i, vec2 place) {
    vec4 r = uScreen[i];
    return all(greaterThan(place, r.xy)) && all(lessThan(place, r.zw));
  }
  vec3 checker(vec2 place, float shade, int found[${MAX_OUTPUTS}], int count) {
    vec2 cell = floor(place / uCell);
    float at = cell.x + cell.y;
    vec3 tone = uTone[found[int(mod(at, float(count)))]];
    float dark = mod(floor(at / float(count)), 2.0);
    vec2 off = abs(fract(place / uCell + 0.5) - 0.5) * uCell;
    vec2 line = 1.0 - smoothstep(vec2(uCell * 0.02), vec2(uCell * 0.02) + fwidth(place), off);
    vec3 color = tone * mix(0.42, 0.62, dark) * (0.75 + 0.25 * shade);
    return mix(color, tone, 0.8 * max(line.x, line.y));
  }
  vec3 rainbow(float h) {
    return pow(0.5 + 0.5 * cos(6.2832 * (h + vec3(0.0, 0.67, 0.33))), vec3(1.6));
  }
  float chance(vec2 p) {
    p = fract(p * vec2(0.1031, 0.1137));
    p += dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
  }
  vec3 filmAt(vec2 place, vec3 world) {
    vec3 p = (world - uMiddle) / uWhole;
    float t = uTime + 2.5;
    if (uSample == 1) {
      int bar = int(mod(floor(place.x / uCell + 0.5), 7.0));
      int bits = 7 - bar;
      return 0.7 * vec3(float((bits >> 1) & 1), float((bits >> 2) & 1), float(bits & 1));
    }
    if (uSample == 2) {
      float far = length(p);
      float wave = fract(far * 9.0 - t * 0.55);
      return rainbow(far * 1.6 - t * 0.09) * pow(wave, 3.0) * smoothstep(1.0, 0.93, wave);
    }
    if (uSample == 3) {
      vec3 q = p * 5.0;
      q += 0.9 * sin(q.yzx * 1.3 + t * vec3(0.5, 0.37, 0.43));
      q += 0.6 * sin(q.zxy * 1.9 - t * vec3(0.31, 0.47, 0.4));
      float v = sin(q.x + q.y + q.z);
      return rainbow(0.18 * v + 0.12 * q.x + t * 0.05) * (0.4 + 0.4 * v);
    }
    if (uSample == 4) {
      vec3 ahead = normalize(vec3(cos(t * 0.11), -0.5, sin(t * 0.11)));
      float behind = fract(t * 0.22 - dot(p, ahead) * 2.2);
      float edge = min(behind, 1.0 - behind);
      vec2 off = abs(fract(place / uCell + 0.5) - 0.5) * uCell;
      vec2 grid = 1.0 - smoothstep(vec2(uCell * 0.025), vec2(uCell * 0.025) + fwidth(place), off);
      return vec3(0.05, 0.6, 1.0) * exp(-behind * 5.0) * (0.25 + max(grid.x, grid.y))
        + vec3(0.7, 0.95, 1.0) * exp(-edge * 60.0);
    }
    vec3 light = vec3(0.0);
    for (int layer = 0; layer < 2; layer++) {
      float size = uCell * (layer == 0 ? 0.8 : 0.5);
      vec2 at = place / size + float(layer) * 17.3;
      float column = floor(at.x);
      at.y -= t * (0.7 + 1.1 * chance(vec2(column, 7.0 + float(layer))));
      vec2 id = vec2(column, floor(at.y)) + 200.0;
      vec2 from = fract(at) - vec2(0.3 + 0.4 * chance(id), 0.72);
      float tail = from.y < 0.0 ? 0.2 : 1.0;
      float bright = exp(-length(vec2(from.x * 1.6, from.y * tail)) * 13.0);
      light += mix(vec3(1.0, 0.5, 0.12), vec3(0.15, 0.5, 1.0), chance(id + 5.0))
        * bright * step(0.6, chance(id + 11.0)) * 1.7;
    }
    return light;
  }
  vec3 pattern(vec2 place, vec3 world, vec3 plain, float shade, int found[${MAX_OUTPUTS}], int count) {
    if (uSample == 0) return checker(place, shade, found, count);
    float strong = min(1.5, 0.75 + 0.25 * float(count));
    return plain + (0.02 + filmAt(place, world)) * strong * (0.6 + 0.4 * shade);
  }`;

/** 出力の番号の札。とがった先が、映像の上。1 辺 256 の座標で描く。 */
function drawNumber(
  g: CanvasRenderingContext2D,
  text: string,
  fill: string,
  ink: string
): void {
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
export function numberTexture(
  output: number,
  fill: string,
  ink: string
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d");
  if (g) drawNumber(g, String(output + 1), fill, ink);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** 番号の塗り。出力ごとに 1 つ作って使い回す (作り直すたびにシェーダーを組み立てさせない)。 */
export const numberMaterial = (output: number, fill: string, ink: string) =>
  new THREE.MeshBasicMaterial({
    map: numberTexture(output, fill, ink),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

/** 番号の札の形。大きさは札ごとに変えるので、使い回す。 */
const LABEL = new THREE.PlaneGeometry();

/** 面に貼る番号。 */
export function numberLabel(
  { at, size }: LitSpot,
  face: VenueSurface,
  material: THREE.MeshBasicMaterial
): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
  const right = vec(face.right);
  const up = vec(face.down).negate();
  const label = new THREE.Mesh(LABEL, material);
  label.applyMatrix4(
    new THREE.Matrix4()
      .makeBasis(right, up, right.clone().cross(up))
      .scale(new THREE.Vector3(size, size, 1))
      .setPosition(...at)
  );
  return label;
}

/** 1 つの出力の画面いっぱいの柄。 */
export function drawScreen(
  canvas: HTMLCanvasElement,
  output: number,
  paper: string,
  ink: string
): void {
  const g = canvas.getContext("2d");
  if (!g) return;
  const { width, height } = canvas;
  const tone = outputColor(output);
  const shade = (by: number) => tone.clone().multiplyScalar(by).getStyle();
  const [plain, bright, line] = [shade(0.42), shade(0.62), shade(0.88)];
  const cell = Math.max(width, height) / 12;
  const from = (length: number) => ((length / 2) % (cell * 2)) - cell * 2;
  g.fillStyle = plain;
  g.fillRect(0, 0, width, height);
  g.fillStyle = bright;
  for (let y = from(height), row = 0; y < height; y += cell, row += 1)
    for (let x = from(width) + (row % 2) * cell; x < width; x += cell * 2)
      g.fillRect(x, y, cell, cell);
  g.fillStyle = line;
  const thick = Math.max(1, cell / 25);
  for (let x = from(width); x < width; x += cell)
    g.fillRect(x - thick / 2, 0, thick, height);
  for (let y = from(height); y < height; y += cell)
    g.fillRect(0, y - thick / 2, width, thick);
  const size = Math.min(width, height) / 2;
  g.save();
  g.translate((width - size) / 2, (height - size) / 2);
  g.scale(size / 256, size / 256);
  drawNumber(g, String(output + 1), paper, ink);
  g.restore();
}
