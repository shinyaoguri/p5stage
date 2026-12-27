/**
 * 取り込んだ 1 枚の映像を、出力の面へ描く (#1213 / ADR 0081 決定 4)。
 *
 * **取り込み (`capture`) と合成 (`draw`) を分ける。** 作品の実行は主の窓の 1 つ、取り込みは出力窓
 * ごとに 1 描画 1 回で、面とマスクが増えて増えるのは図形を描く回数だけ。どこに何を描くかは
 * 使う側 (`frame.ts`) が決める。
 */

import {
  MAX_CAST_MASK_POINTS,
  quadHomography,
  type CastThrow,
  type Point,
  type Quad,
  type Rect,
  type Size,
} from "@p5stage/shared";

import {
  FADE,
  MARKS,
  TINT,
  TONE,
  drawFaded,
  link,
  setTint,
  type Tint,
} from "./program";
import { VenuePass, type Venue } from "./venue-pass";

/** 出力の 1 面。 */
export interface Face {
  /** 映像のどこを映すか。映像全体を 0〜1 とした矩形 (左上が原点)。はみ出した所は黒。 */
  readonly source: Rect;
  /** 出力のどこへ映すか (出力の画素、左上が原点)。 */
  readonly quad: Quad;
  /** ふちのぼかし (#1458)。出力の点 (x, y, 0, 1) に掛ける。形は `ViewDraw` と同じ。 */
  readonly fade?: readonly number[];
}

/** 1 描画で描くもの。面を並びの順に描き、その前にマスクを黒で塗る。 */
export interface Picture {
  readonly faces: readonly Face[];
  /** 多角形の頂点 (出力の画素)。凹んでいてもよい。 */
  readonly masks: readonly (readonly Point[])[];
  /** `masks` と同じ並びの、外側へぼかす幅 (出力の画素。#1458)。無ければ、どれもぼかさない。 */
  readonly blurs?: readonly number[];
  /** 模型から計算した絵。`faces` の代わりに描く。 */
  readonly venue?: Venue;
  /** 模擬投影で模型に当てる絵。`venue` のあるときだけ使う。 */
  readonly beams?: readonly Beam[];
  /** 面の枠線と中央の十字を重ねるか (#1453)。 */
  readonly marks?: boolean;
  /** 明るさと色 (#1454)。マスクと、何も映さない所には掛けない。 */
  readonly tint?: Tint;
}

/** 出力 1 つの最終の絵 (`size` の画素) と、それを当てる機器。 */
export interface Beam {
  readonly picture: Picture;
  readonly size: Size;
  readonly throw: CastThrow;
}

const VERTEX = `#version 300 es
uniform mat3 u_place;
uniform vec4 u_source;
out vec2 v_uv;
out vec2 v_unit;
void main() {
  vec2 unit = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  v_unit = unit;
  v_uv = u_source.xy + unit * u_source.zw;
  vec3 at = u_place * vec3(unit, 1.0);
  gl_Position = vec4(at.xy, 0.0, at.z);
}`;

// 作品の透けた所は、投影では光を出さない (黒)。取り込みで alpha を掛けてあるので、足すだけでよい。
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_image;
uniform bool u_marks;
uniform float u_height;
in vec2 v_uv;
in vec2 v_unit;
out vec4 color;
${MARKS}
${TINT}
${FADE}
void main() {
  bool inside = v_uv == clamp(v_uv, 0.0, 1.0);
  color = vec4(inside ? texture(u_image, v_uv).rgb : vec3(0.0), 1.0);
  vec3 plain = tinted(color.rgb);
  color.rgb = marked(plain, v_unit);
  // 枠線は、ぼかしたふちの上でも見せる。
  if (color.rgb == plain)
    color.a = softened(vec4(gl_FragCoord.x, u_height - gl_FragCoord.y, 0.0, 1.0));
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

// ふちをぼかすマスク。中は黒のまま、外へ離れるほど下の絵を残す。凹んだ形と交わる線の扱いは、ステンシルで
// 塗るときと同じく、縁を横切る回数の偶奇で決める。
const SOFT_MASK_FRAGMENT = `#version 300 es
precision highp float;
const int MOST = ${MAX_CAST_MASK_POINTS};
uniform vec2 u_points[MOST];
uniform int u_count;
uniform float u_blur;
uniform float u_height;
out vec4 color;
void main() {
  vec2 at = vec2(gl_FragCoord.x, u_height - gl_FragCoord.y);
  float near = 1e12;
  bool inside = false;
  for (int i = 0; i < u_count; i++) {
    vec2 a = u_points[i];
    vec2 b = u_points[(i + 1) % u_count];
    vec2 side = b - a;
    vec2 from = at - a;
    float along = clamp(dot(from, side) / max(dot(side, side), 1e-9), 0.0, 1.0);
    vec2 off = from - side * along;
    near = min(near, dot(off, off));
    if ((a.y > at.y) != (b.y > at.y) &&
        from.x < side.x * from.y / side.y) inside = !inside;
  }
  float light = inside ? 0.0 : smoothstep(0.0, 1.0, sqrt(near) / u_blur);
  color = vec4(0.0, 0.0, 0.0, 1.0 - pow(light, 1.0 / ${TONE}));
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

/** 合成に要る WebGL の設定。マスクの塗りにステンシル、模型の前後に奥行きを使う。 */
export const CONTEXT_OPTIONS: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  stencil: true,
  depth: true,
};

export class Compositor {
  readonly #gl: WebGL2RenderingContext;
  readonly #image: WebGLProgram;
  readonly #mask: WebGLProgram;
  readonly #place: WebGLUniformLocation | null;
  readonly #source: WebGLUniformLocation | null;
  readonly #marks: WebGLUniformLocation | null;
  readonly #fade: WebGLUniformLocation | null;
  readonly #height: WebGLUniformLocation | null;

  /** ふちをぼかすマスクがあるときだけ作る。 */
  #softMask: WebGLProgram | null = null;
  readonly #plane: WebGLBuffer;
  #venue: VenuePass | null = null;

  /** WebGL を使えなければ投げる。 */
  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#image = link(gl, VERTEX, FRAGMENT);
    this.#mask = link(gl, MASK_VERTEX, MASK_FRAGMENT);
    this.#place = gl.getUniformLocation(this.#image, "u_place");
    this.#source = gl.getUniformLocation(this.#image, "u_source");
    this.#marks = gl.getUniformLocation(this.#image, "u_marks");
    this.#fade = gl.getUniformLocation(this.#image, "u_fade");
    this.#height = gl.getUniformLocation(this.#image, "u_height");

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
  draw(picture: Picture): void {
    const gl = this.#gl;
    const { venue, beams = [] } = picture;
    const output = {
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
    };
    if (venue !== undefined) {
      this.#venue ??= new VenuePass(gl);
      this.#venue.prepare(venue);
    }
    const lamps = beams.map((beam) => ({
      size: beam.size,
      throw: beam.throw,
      paint: () => this.#compose(beam.picture, beam.size),
    }));
    if (venue && lamps.length > 0) this.#venue!.develop(venue.mesh, lamps);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, output.width, output.height);
    if (venue && lamps.length > 0) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.#venue!.light(venue, output, lamps);
    } else this.#compose(picture, output);
  }

  /** いま描き込む先へ、1 枚の絵を描く。出力窓の絵も、模擬投影で当てる絵もここで描く。 */
  #compose(
    { faces, masks, blurs, venue, marks, tint }: Picture,
    output: Size
  ): void {
    const gl = this.#gl;
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (venue !== undefined) this.#venue!.draw(venue, output, marks, tint);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#plane);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.useProgram(this.#image);
    gl.uniform1i(this.#marks, marks ? 1 : 0);
    setTint(gl, this.#image, tint);
    gl.uniform1f(this.#height, output.height);
    for (const { source, quad, fade } of faces) {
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
      drawFaded(gl, this.#fade, fade, () =>
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      );
    }

    if (masks.length === 0) return;
    gl.useProgram(this.#mask);
    gl.enable(gl.STENCIL_TEST);
    masks.forEach((points, index) => {
      if (!blurs?.[index]) this.#paint(points, output);
    });
    gl.disable(gl.STENCIL_TEST);
    masks.forEach((points, index) => {
      const blur = blurs?.[index];
      if (blur) this.#soften(points, blur, output);
    });
  }

  /** ふちを外側へ `blur` 画素ぼかして塗る。届く範囲の矩形の画素ごとに、縁からの距離を測る。 */
  #soften(points: readonly Point[], blur: number, output: Size): void {
    const gl = this.#gl;
    this.#softMask ??= link(gl, MASK_VERTEX, SOFT_MASK_FRAGMENT);
    const at = (name: string) => gl.getUniformLocation(this.#softMask!, name);
    gl.useProgram(this.#softMask);
    gl.uniform2fv(
      at("u_points"),
      points.flatMap(({ x, y }) => [x, y])
    );
    gl.uniform1i(at("u_count"), points.length);
    gl.uniform1f(at("u_blur"), blur);
    gl.uniform1f(at("u_height"), output.height);
    const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
    const [left, right] = [Math.min(...xs) - blur, Math.max(...xs) + blur];
    const [top, bottom] = [Math.min(...ys) - blur, Math.max(...ys) + blur];
    this.#fill(
      [
        { x: left, y: top },
        { x: right, y: top },
        { x: right, y: bottom },
        { x: left, y: bottom },
      ],
      output
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
    gl.disable(gl.BLEND);
  }

  /** 多角形の頂点を、描ける座標にして渡す。 */
  #fill(points: readonly Point[], output: Size): void {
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
  }

  /**
   * 多角形を黒で塗る。扇形に分けた三角形が奇数回重なる所が多角形の中なので、まず重なりの偶奇を
   * ステンシルに描き、次に奇数の所だけを塗りながら 0 に戻す。凹んだ形も分割せずに塗れる。
   */
  #paint(points: readonly Point[], output: Size): void {
    const gl = this.#gl;
    this.#fill(points, output);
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
