/**
 * 取り込んだ 1 枚の映像を、出力の面へ描く (#1213 / ADR 0081 決定 4)。
 *
 * **取り込み (`capture`) と合成 (`draw`) を分ける。** 作品の実行は主の窓の 1 つ、取り込みは出力窓
 * ごとに 1 描画 1 回で、面とマスクが増えて増えるのは図形を描く回数だけ。どこに何を描くかは
 * 使う側 (`frame.ts`) が決める。
 */

import {
  quadHomography,
  type CastThrow,
  type Matrix34,
  type OutputView,
  type Point,
  type Quad,
  type Rect,
  type Size,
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
  /** 模擬投影で模型に当てる絵。`venue` のあるときだけ使う。 */
  readonly beams?: readonly Beam[];
}

/** 出力 1 つの最終の絵 (`size` の画素) と、それを当てる機器。`throw` は `native` の画素へ写す。 */
export interface Beam {
  readonly picture: Picture;
  readonly size: Size;
  readonly native: Size;
  readonly throw: CastThrow;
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
uniform float u_shade;
uniform bool u_shadow;
uniform vec4 u_source;
in float v_depth;
in vec3 v_at;
in vec3 v_point;
out vec4 color;
void main() {
  // 影の判定用の奥行きは、画素 1 つぶんの傾きだけ奥へずらす。面が自分に影を落とさない。
  float back = u_shadow ? fwidth(v_depth) + v_depth * 0.002 : 0.0;
  if (v_depth < NEAR) discard;
  // 同じ面を 2 回描いたときの丸めの差で欠けないよう、映像はわずかに手前へ置く。
  gl_FragDepth = 1.0 - NEAR / (v_depth * (u_paint ? 0.9995 : 1.0) + back);
  color = vec4(0.0, 0.0, 0.0, 1.0);
  if (!u_paint) {
    // 隣り合う面を見分けられるだけの、向きで決まる暗い灰色。
    if (u_shade > 0.0) {
      vec3 n = normalize(cross(dFdx(v_point), dFdy(v_point)));
      color.rgb = vec3(
        u_shade * (0.09 + 0.1 * abs(dot(n, vec3(0.36, 0.48, 0.8))))
      );
    }
    return;
  }
  vec2 uv = v_at.xy / v_at.z;
  if (v_at.z <= 0.0 || uv != clamp(uv, u_source.xy, u_source.xy + u_source.zw))
    discard;
  if (uv == clamp(uv, 0.0, 1.0)) color.rgb = texture(u_image, uv).rgb;
}`;

// 模擬投影。機器から見て表を向き、手前に遮る物の無い所にだけ、出力の絵を足す。
const BEAM_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
const float NEAR = 0.05;
// 光の届く所。絵が黒くても、届かない所と見分けられるだけ明るくする。
const vec3 REACHED = vec3(0.055);
uniform sampler2D u_image;
uniform sampler2D u_shadows;
uniform vec4 u_away;
uniform vec3 u_from;
uniform vec2 u_native;
uniform bool u_screen;
in float v_depth;
in vec3 v_at;
in vec3 v_point;
out vec4 color;
void main() {
  // 表を向いた面だけを描くので、この向きは面の表になる。
  vec3 front = cross(dFdx(v_point), dFdy(v_point));
  if (v_depth < NEAR || v_at.z <= 0.0) discard;
  gl_FragDepth = 1.0 - NEAR / (v_depth * 0.9995);
  vec2 uv = v_at.xy / v_at.z / u_native;
  if (uv != clamp(uv, 0.0, 1.0)) discard;
  uv.y = 1.0 - uv.y;
  if (!u_screen) {
    float away = dot(vec4(v_point, 1.0), u_away);
    float nearest = NEAR / max(1.0 - texture(u_shadows, uv).r, 1e-6);
    if (away < NEAR || away > nearest || dot(front, u_from - v_point) <= 0.0)
      discard;
  }
  color = vec4((u_screen ? vec3(0.0) : REACHED) + texture(u_image, uv).rgb, 1.0);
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

/** 絵を描き込む先。`depth` は、あとで読む奥行きか、描く間だけの奥行きとステンシル。 */
class Target {
  readonly size: Size;
  readonly image: WebGLTexture | null;
  readonly #gl: WebGL2RenderingContext;
  readonly #frame: WebGLFramebuffer;
  readonly #depth: WebGLRenderbuffer | null = null;

  constructor(
    gl: WebGL2RenderingContext,
    size: Size,
    use: "picture" | "shadow"
  ) {
    this.#gl = gl;
    this.size = size;
    const { width, height } = size;
    this.#frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#frame);
    this.image = gl.createTexture();
    // 取り込んだ映像は 0 番に置いたまま。
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.image);
    const picture = use === "picture";
    gl.texStorage2D(
      gl.TEXTURE_2D,
      1,
      picture ? gl.RGBA8 : gl.DEPTH_COMPONENT24,
      width,
      height
    );
    const filter = picture ? gl.LINEAR : gl.NEAREST;
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, filter],
      [gl.TEXTURE_MAG_FILTER, filter],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      picture ? gl.COLOR_ATTACHMENT0 : gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      this.image,
      0
    );
    if (picture) {
      this.#depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.#depth);
      gl.renderbufferStorage(
        gl.RENDERBUFFER,
        gl.DEPTH24_STENCIL8,
        width,
        height
      );
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER,
        gl.DEPTH_STENCIL_ATTACHMENT,
        gl.RENDERBUFFER,
        this.#depth
      );
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  bind(): void {
    this.#gl.bindFramebuffer(this.#gl.FRAMEBUFFER, this.#frame);
    this.#gl.viewport(0, 0, this.size.width, this.size.height);
  }

  remove(): void {
    this.#gl.deleteFramebuffer(this.#frame);
    this.#gl.deleteTexture(this.image);
    this.#gl.deleteRenderbuffer(this.#depth);
  }
}

/** 模型から計算した絵を描く。模型の全体で奥行きを決めてから、面に置いた映像を描く。 */
class VenuePass {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #points: WebGLBuffer;
  #beam: WebGLProgram | null = null;
  #mesh: VenueMesh | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#program = link(gl, VENUE_VERTEX, VENUE_FRAGMENT);
    this.#points = gl.createBuffer();
  }

  /** 模型の三角形と、見る位置を渡す。uniform の場所を引く関数を返す。 */
  #use(
    program: WebGLProgram,
    mesh: VenueMesh,
    { matrix, depth }: Pick<CastThrow, "matrix" | "depth">,
    { width, height }: Size
  ): (name: string) => WebGLUniformLocation | null {
    const gl = this.#gl;
    const at = (name: string) => gl.getUniformLocation(program, name);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#points);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    if (mesh !== this.#mesh) {
      gl.bufferData(gl.ARRAY_BUFFER, mesh.points, gl.STATIC_DRAW);
      this.#mesh = mesh;
    }
    gl.uniformMatrix3x4fv(at("u_view"), false, matrix);
    gl.uniform4fv(at("u_depth"), depth);
    gl.uniform2f(at("u_size"), width, height);
    return at;
  }

  /** 機器から見て、いちばん手前の物までの奥行きを `target` に描く。 */
  shadow(mesh: VenueMesh, thrown: CastThrow, native: Size, target: Target) {
    const gl = this.#gl;
    target.bind();
    const at = this.#use(this.#program, mesh, thrown, native);
    gl.uniform1i(at("u_paint"), 0);
    gl.uniform1i(at("u_shadow"), 1);
    gl.uniform1f(at("u_shade"), 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.frontFace(gl.CCW);
    this.#block(mesh, false);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  /** 光を遮る物をすべて描く。 */
  #block({ parts }: VenueMesh, frontOnly: boolean): void {
    const gl = this.#gl;
    for (const { start, count, oneSided } of parts) {
      if (oneSided || frontOnly) gl.enable(gl.CULL_FACE);
      else gl.disable(gl.CULL_FACE);
      gl.drawArrays(gl.TRIANGLES, start, count);
    }
  }

  /** 会場の絵の上に、機器 1 台の光を足す。`draw` の直後に、同じ `venue` で呼ぶ。 */
  light(
    { mesh, matrix, depth }: Venue,
    output: Size,
    { throw: thrown, native }: Beam,
    image: Target,
    shadows: Target | null
  ): void {
    const gl = this.#gl;
    this.#beam ??= link(gl, VENUE_VERTEX, BEAM_FRAGMENT);
    const at = this.#use(this.#beam, mesh, { matrix, depth }, output);
    gl.uniformMatrix3x4fv(at("u_place"), false, thrown.matrix);
    gl.uniform4fv(at("u_away"), thrown.depth);
    gl.uniform3fv(at("u_from"), thrown.from ?? [0, 0, 0]);
    gl.uniform2f(at("u_native"), native.width, native.height);
    gl.uniform1i(at("u_screen"), thrown.part === null ? 0 : 1);
    gl.uniform1i(at("u_image"), 1);
    gl.uniform1i(at("u_shadows"), 2);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, image.image);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, shadows?.image ?? null);
    gl.activeTexture(gl.TEXTURE0);

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    // 重なる光をすべて足すので、奥行きは書き換えない。
    gl.depthMask(false);
    const lit = thrown.part === null ? mesh.parts : [mesh.parts[thrown.part]];
    for (const part of lit)
      if (part) gl.drawArrays(gl.TRIANGLES, part.start, part.count);
    gl.depthMask(true);
    for (const test of [gl.DEPTH_TEST, gl.CULL_FACE, gl.BLEND])
      gl.disable(test);
  }

  /** @param dim 地の灰色の明るさ。模擬投影では、光の届く所が目立つよう落とす。 */
  draw(
    { mesh, matrix, depth, alone, draws, clip, shade }: Venue,
    output: Size,
    dim = 1
  ): void {
    const gl = this.#gl;
    const { parts } = mesh;
    const at = this.#use(this.#program, mesh, { matrix, depth }, output);
    gl.uniform1i(at("u_shadow"), 0);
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
    gl.uniform1f(at("u_shade"), shade ? dim : 0);

    if (alone === null) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.frontFace(turnOf(matrix) < 0 ? gl.CW : gl.CCW);
      gl.uniform1i(paint, 0);
      // 編集の絵では、部屋の外からも中が見えるよう、裏を向いた面を抜く。
      this.#block(mesh, shade === true);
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
  /** 機器ごとの、最終の絵と影。模擬投影の間だけ持つ。 */
  #targets: { image: Target; shadows: Target | null }[] = [];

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
  draw(picture: Picture): void {
    const gl = this.#gl;
    const { venue, beams = [] } = picture;
    const output = {
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
    };
    this.#prepare(beams);
    if (venue !== undefined)
      beams.forEach((beam, index) => {
        const { image, shadows } = this.#targets[index]!;
        image.bind();
        this.#compose(beam.picture, beam.size);
        if (shadows === null) return;
        this.#venue ??= new VenuePass(gl);
        this.#venue.shadow(venue.mesh, beam.throw, beam.native, shadows);
      });

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, output.width, output.height);
    this.#compose(picture, output);
    if (venue === undefined) return;
    beams.forEach((beam, index) => {
      const { image, shadows } = this.#targets[index]!;
      this.#venue!.light(venue, output, beam, image, shadows);
    });
  }

  /** 描き込む先を、機器の数と大きさに合わせる。 */
  #prepare(beams: readonly Beam[]): void {
    const same =
      beams.length === this.#targets.length &&
      beams.every(({ size, throw: { from } }, index) => {
        const { image, shadows } = this.#targets[index]!;
        return (
          image.size.width === size.width &&
          image.size.height === size.height &&
          (shadows === null) === (from === null)
        );
      });
    if (same) return;
    for (const { image, shadows } of this.#targets) {
      image.remove();
      shadows?.remove();
    }
    this.#targets = beams.map(({ size, throw: { from } }) => ({
      image: new Target(this.#gl, size, "picture"),
      shadows: from && new Target(this.#gl, size, "shadow"),
    }));
  }

  /** いま描き込む先へ、1 枚の絵を描く。出力窓の絵も、模擬投影で当てる絵もここで描く。 */
  #compose({ faces, masks, venue, beams }: Picture, output: Size): void {
    const gl = this.#gl;
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (venue !== undefined) {
      this.#venue ??= new VenuePass(gl);
      this.#venue.draw(venue, output, beams ? 0.55 : 1);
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
