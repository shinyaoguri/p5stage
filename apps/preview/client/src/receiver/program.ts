/** シェーダーを組む。どちらの合成 (`compositor.ts`・`venue-pass.ts`) も使う。 */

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
