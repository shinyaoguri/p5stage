/**
 * 取り込んだ 1 枚の映像を、出力の面へ描く (#1213 / ADR 0081 決定 4)。
 *
 * **取り込み (`capture`) と合成 (`draw`) を分ける。** 作品の実行は主の窓の 1 つ、取り込みは出力窓
 * ごとに 1 描画 1 回で、面とマスクが増えて増えるのは図形を描く回数だけ。どこに何を描くかは
 * 使う側 (`frame.ts`) が決める。
 */

import {
  quadHomography,
  type Matrix34,
  type OutputView,
  type Point,
  type Quad,
  type Rect,
  type VenueMesh,
} from "@p5stage/shared";

/** 出力の 1 面。 */
export interface Face {
  /** 映像のどこを映すか。映像全体を 0〜1 とした矩形 (左上が原点)。はみ出した所は黒。 */
  readonly source: Rect;
  /** 出力のどこへ映すか (出力の画素、左上が原点)。 */
  readonly quad: Quad;
}

/** 1 描画で描くもの。面を並びの順に描き、その前にマスクを黒で塗る。 */
export interface Picture {
  readonly faces: readonly Face[];
  /** 多角形の頂点 (出力の画素)。凹んでいてもよい。 */
  readonly masks: readonly (readonly Point[])[];
  /** 模型から計算した絵。`faces` の代わりに描く。 */
  readonly venue?: Venue;
}

/** 模型と見え方。`matrix` は出力の画素、`draws` の行列と範囲は映像を 0〜1 とした座標へ写す。 */
export interface Venue extends OutputView {
  readonly mesh: VenueMesh;
  /** 描く範囲 (出力の画素)。 */
  readonly clip: Rect;
}

const VERTEX = `#version 300 es
uniform mat3 u_place;
uniform vec4 u_source;
out vec2 v_uv;
void main() {
  vec2 unit = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  v_uv = u_source.xy + unit * u_source.zw;
  vec3 at = u_place * vec3(unit, 1.0);
  gl_Position = vec4(at.xy, 0.0, at.z);
}`;

// 作品の透けた所は、投影では光を出さない (黒)。取り込みで alpha を掛けてあるので、足すだけでよい。
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_image;
in vec2 v_uv;
out vec4 color;
void main() {
  bool inside = v_uv == clamp(v_uv, 0.0, 1.0);
  color = vec4(inside ? texture(u_image, v_uv).rgb : vec3(0.0), 1.0);
}`;

const MASK_VERTEX = `#version 300 es
layout(location = 0) in vec2 a_at;
void main() {
  gl_Position = vec4(a_at, 0.0, 1.0);
}`;

const MASK_FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
void main() {
  color = vec4(0.0, 0.0, 0.0, 1.0);
}`;

// 奥行きは補正の前の値で比べる。補正で w が変わっても、遮る順は変わらない。
const VENUE_VERTEX = `#version 300 es
layout(location = 0) in vec3 a_point;
uniform mat3x4 u_view;
uniform mat3x4 u_place;
uniform vec4 u_depth;
uniform vec2 u_size;
out float v_depth;
out vec3 v_at;
out vec3 v_point;
void main() {
  v_point = a_point;
  vec4 point = vec4(a_point, 1.0);
  vec3 at = point * u_view;
  v_at = point * u_place;
  v_depth = dot(point, u_depth);
  gl_Position = vec4(
    2.0 * at.x / u_size.x - at.z,
    at.z - 2.0 * at.y / u_size.y,
    0.0,
    at.z
  );
}`;

// 近くの 5 cm は、吊った天井の面などに遮られないよう数えない (ステージエディタの near と同じ)。
const VENUE_FRAGMENT = `#version 300 es
precision highp float;
const float NEAR = 0.05;
uniform sampler2D u_image;
uniform bool u_paint;
uniform bool u_shade;
uniform vec4 u_source;
in float v_depth;
in vec3 v_at;
in vec3 v_point;
out vec4 color;
void main() {
  if (v_depth < NEAR) discard;
  // 同じ面を 2 回描いたときの丸めの差で欠けないよう、映像はわずかに手前へ置く。
  gl_FragDepth = 1.0 - NEAR / (v_depth * (u_paint ? 0.9995 : 1.0));
  color = vec4(0.0, 0.0, 0.0, 1.0);
  if (!u_paint) {
    // 隣り合う面を見分けられるだけの、向きで決まる暗い灰色。
    if (u_shade) {
      vec3 n = normalize(cross(dFdx(v_point), dFdy(v_point)));
      color.rgb = vec3(0.09 + 0.1 * abs(dot(n, vec3(0.36, 0.48, 0.8))));
    }
    return;
  }
  vec2 uv = v_at.xy / v_at.z;
  if (v_at.z <= 0.0 || uv != clamp(uv, u_source.xy, u_source.xy + u_source.zw))
    discard;
  if (uv == clamp(uv, 0.0, 1.0)) color.rgb = texture(u_image, uv).rgb;
}`;

/** 3 × 3 の部分の行列式。負なら、補正で絵が裏返っている。 */
function turnOf([a, b, c, , d, e, f, , g, h, i]: Matrix34): number {
  return (
    a! * (e! * i! - f! * h!) -
    b! * (d! * i! - f! * g!) +
    c! * (d! * h! - e! * g!)
  );
}

/**
 * 面を出力の画素に置く行列 (列優先)。描けない四隅 (潰れている・凸でない) は null。
 *
 * 単位矩形 → 出力の画素の射影変換に、画素 → クリップ座標 (上が +1) の変換を掛けたもの。
 */
export function placement(
  quad: Quad,
  output: { readonly width: number; readonly height: number }
): Float32Array | null {
  const m = quadHomography(quad);
  if (m === null) return null;
  const sx = 2 / output.width;
  const sy = -2 / output.height;
  const [a, b, c, d, e, f, g, h, i] = m;
  return new Float32Array([
    a * sx - g,
    d * sy + g,
    g,
    b * sx - h,
    e * sy + h,
    h,
    c * sx - i,
    f * sy + i,
    i,
  ]);
}

function link(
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

/** 合成に要る WebGL の設定。マスクの塗りにステンシル、模型の前後に奥行きを使う。 */
export const CONTEXT_OPTIONS: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  stencil: true,
  depth: true,
};

/** 模型から計算した絵を描く。模型の全体で奥行きを決めてから、面に置いた映像を描く。 */
class VenuePass {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #points: WebGLBuffer;
  #mesh: VenueMesh | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#program = link(gl, VENUE_VERTEX, VENUE_FRAGMENT);
    this.#points = gl.createBuffer();
  }

  draw(
    { mesh, matrix, depth, alone, draws, clip, shade }: Venue,
    output: { readonly width: number; readonly height: number }
  ): void {
    const gl = this.#gl;
    const at = (name: string) => gl.getUniformLocation(this.#program, name);
    const { parts } = mesh;
    gl.useProgram(this.#program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#points);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    if (mesh !== this.#mesh) {
      gl.bufferData(gl.ARRAY_BUFFER, mesh.points, gl.STATIC_DRAW);
      this.#mesh = mesh;
    }
    gl.uniformMatrix3x4fv(at("u_view"), false, matrix);
    gl.uniform4fv(at("u_depth"), depth);
    gl.uniform2f(at("u_size"), output.width, output.height);
    const left = Math.round(clip.x);
    const top = Math.round(clip.y);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(
      left,
      output.height - Math.round(clip.y + clip.height),
      Math.round(clip.x + clip.width) - left,
      Math.round(clip.y + clip.height) - top
    );
    const paint = at("u_paint");
    gl.uniform1i(at("u_shade"), shade ? 1 : 0);

    if (alone === null) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.frontFace(turnOf(matrix) < 0 ? gl.CW : gl.CCW);
      gl.uniform1i(paint, 0);
      for (const { start, count, oneSided } of parts) {
        // 編集の絵では、部屋の外からも中が見えるよう、裏を向いた面を抜く。
        if (oneSided || shade) gl.enable(gl.CULL_FACE);
        else gl.disable(gl.CULL_FACE);
        gl.drawArrays(gl.TRIANGLES, start, count);
      }
      // 映像は、どの面でも表にだけ映る。
      gl.enable(gl.CULL_FACE);
    } else if (shade) {
      const part = parts[alone];
      gl.uniform1i(paint, 0);
      if (part) gl.drawArrays(gl.TRIANGLES, part.start, part.count);
    }

    gl.uniform1i(paint, 1);
    for (const { part, place, source } of draws) {
      const { start, count } = parts[part] ?? {};
      if (start === undefined || count === undefined) continue;
      if (alone !== null && part !== alone) continue;
      gl.uniformMatrix3x4fv(at("u_place"), false, place);
      gl.uniform4f(
        at("u_source"),
        source.x,
        source.y,
        source.width,
        source.height
      );
      gl.drawArrays(gl.TRIANGLES, start, count);
    }
    for (const test of [gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST])
      gl.disable(test);
  }
}

export class Compositor {
  readonly #gl: WebGL2RenderingContext;
  readonly #image: WebGLProgram;
  readonly #mask: WebGLProgram;
  readonly #place: WebGLUniformLocation | null;
  readonly #source: WebGLUniformLocation | null;

  readonly #plane: WebGLBuffer;
  #venue: VenuePass | null = null;

  /** WebGL を使えなければ投げる。 */
  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#image = link(gl, VERTEX, FRAGMENT);
    this.#mask = link(gl, MASK_VERTEX, MASK_FRAGMENT);
    this.#place = gl.getUniformLocation(this.#image, "u_place");
    this.#source = gl.getUniformLocation(this.#image, "u_source");

    this.#plane = gl.createBuffer();
    gl.enableVertexAttribArray(0);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  /** 作品の canvas を取り込む。汚れた canvas では `SecurityError` を投げる。 */
  capture(canvas: TexImageSource): void {
    const gl = this.#gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  }

  /** 取り込んだ映像を面に描き、マスクで塗る。面が無ければ黒のまま。 */
  draw({ faces, masks, venue }: Picture): void {
    const gl = this.#gl;
    const output = {
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
    };
    gl.viewport(0, 0, output.width, output.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (venue !== undefined) {
      this.#venue ??= new VenuePass(gl);
      this.#venue.draw(venue, output);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#plane);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.useProgram(this.#image);
    for (const { source, quad } of faces) {
      const matrix = placement(quad, output);
      if (matrix === null) continue;
      gl.uniformMatrix3fv(this.#place, false, matrix);
      gl.uniform4f(
        this.#source,
        source.x,
        source.y,
        source.width,
        source.height
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    if (masks.length === 0) return;
    gl.useProgram(this.#mask);
    gl.enable(gl.STENCIL_TEST);
    for (const points of masks) this.#paint(points, output);
    gl.disable(gl.STENCIL_TEST);
  }

  /**
   * 多角形を黒で塗る。扇形に分けた三角形が奇数回重なる所が多角形の中なので、まず重なりの偶奇を
   * ステンシルに描き、次に奇数の所だけを塗りながら 0 に戻す。凹んだ形も分割せずに塗れる。
   */
  #paint(points: readonly Point[], output: { width: number; height: number }) {
    const gl = this.#gl;
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array(
        points.flatMap(({ x, y }) => [
          (x / output.width) * 2 - 1,
          1 - (y / output.height) * 2,
        ])
      ),
      gl.STREAM_DRAW
    );
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.ALWAYS, 0, 1);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
    gl.drawArrays(gl.TRIANGLE_FAN, 0, points.length);

    gl.colorMask(true, true, true, true);
    gl.stencilFunc(gl.EQUAL, 1, 1);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.ZERO);
    gl.drawArrays(gl.TRIANGLE_FAN, 0, points.length);
  }
}
