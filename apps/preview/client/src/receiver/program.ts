/** シェーダーを組む。どちらの合成 (`compositor.ts`・`venue-pass.ts`) も使う。 */

import type { CastColor } from "@p5stage/shared";

/**
 * 面の枠線と中央の十字を重ねる (#1453)。`at` は面に置いた範囲を 0〜1 とした位置。明るい絵の上でも
 * 見えるよう、2 画素の白い線を黒でふちどる。使う側は `u_marks` を宣言しておく。
 */
export const MARKS = `vec3 marked(vec3 rgb, vec2 at) {
  if (!u_marks) return rgb;
  vec2 pixel = max(fwidth(at), 1e-6);
  vec2 edge = min(at, 1.0 - at) / pixel;
  vec2 off = abs(at - 0.5);
  vec2 from = off / pixel;
  float cross = min(
    off.y < 0.08 ? from.x : 1e6,
    off.x < 0.08 ? from.y : 1e6
  );
  // 端は内側だけ、十字は両側に描くので、数え始めが違う。
  float line = min(min(edge.x, edge.y), cross + 1.0);
  return line < 2.0 ? vec3(1.0) : line < 3.0 ? vec3(0.0) : rgb;
}`;

/** 出力 1 つの明るさと色 (#1454)。`gain` を掛けて `lift` を足す。 */
export interface Tint {
  readonly gain: readonly [number, number, number];
  readonly lift: number;
}

export function tintOf({
  brightness,
  contrast,
  red,
  green,
  blue,
}: CastColor): Tint {
  const all = brightness * contrast;
  return {
    gain: [red * all, green * all, blue * all],
    lift: 0.5 - 0.5 * contrast,
  };
}

/** 使う側は、描く前に {@link setTint} で値を渡す。渡さないと黒になる。 */
export const TINT = `uniform vec3 u_gain;
uniform float u_lift;
vec3 tinted(vec3 rgb) {
  return clamp(rgb * u_gain + u_lift, 0.0, 1.0);
}`;

export function setTint(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  { gain, lift }: Tint = { gain: [1, 1, 1], lift: 0 }
): void {
  gl.uniform3f(gl.getUniformLocation(program, "u_gain"), ...gain);
  gl.uniform1f(gl.getUniformLocation(program, "u_lift"), lift);
}

export function link(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string
): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, text] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (shader === null) throw new Error("シェーダーを作れませんでした");
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "合成を始められません");
  }
  return program;
}
