/**
 * 取り込んだ 1 枚の映像を、出力の面へ描く (#1213 / ADR 0081 決定 4)。
 *
 * **取り込み (`capture`) と合成 (`draw`) を分ける。** 作品の実行は主の窓の 1 つ、取り込みは出力窓
 * ごとに 1 描画 1 回で、面が増えて増えるのは四角形を描く回数だけ。面をどう作るか (四隅・マスク・
 * 映像のどこを切り出すか) は使う側が決める。
 */

import { quadHomography, type Quad, type Rect } from "@p5stage/shared";

/** 出力の 1 面。 */
export interface Face {
  /** 映像のどこを映すか。映像全体を 0〜1 とした矩形 (左上が原点)。 */
  readonly source: Rect;
  /** 出力のどこへ映すか (出力の画素、左上が原点)。 */
  readonly quad: Quad;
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
  color = vec4(texture(u_image, v_uv).rgb, 1.0);
}`;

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

export class Compositor {
  readonly #gl: WebGL2RenderingContext;
  readonly #place: WebGLUniformLocation | null;
  readonly #source: WebGLUniformLocation | null;

  /** WebGL を使えなければ投げる。 */
  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    const program = gl.createProgram();
    for (const [type, text] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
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
    gl.useProgram(program);
    this.#place = gl.getUniformLocation(program, "u_place");
    this.#source = gl.getUniformLocation(program, "u_source");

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

  /** 取り込んだ映像を面に描く。面が無ければ黒のまま。 */
  draw(faces: readonly Face[]): void {
    const gl = this.#gl;
    const output = {
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
    };
    gl.viewport(0, 0, output.width, output.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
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
  }
}
