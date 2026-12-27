/**
 * 模型から計算した絵 (#1393 / ADR 1393)。面に置いた映像・重なりの受け持ち (#1410)・模擬投影 (#1404)。
 */

import {
  MAX_CAST_OUTPUTS,
  type CastThrow,
  type Matrix34,
  type OutputView,
  type Rect,
  type Size,
  type VenueMesh,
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

/** 模型と見え方。`matrix` は出力の画素、`draws` の行列と範囲は映像を 0〜1 とした座標へ写す。 */
export interface Venue extends OutputView {
  readonly mesh: VenueMesh;
  /** 描く範囲 (出力の画素)。 */
  readonly clip: Rect;
}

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
// `reach` は、機器の光が届けば、絵の端からの近さ (端で 0、中央で 1)、届かなければ 0 を返す。
const REACH = `precision highp float;
precision highp int;
precision highp sampler2DArray;
const int MOST = ${MAX_CAST_OUTPUTS};
const float NEAR = 0.05;
const float TONE = ${TONE};
uniform int u_count;
uniform mat3x4 u_thrown[MOST];
uniform vec4 u_aways[MOST];
uniform vec3 u_froms[MOST];
uniform sampler2DArray u_shadows;
float reach(int i, vec3 point, vec3 front, out vec2 uv) {
  vec4 p = vec4(point, 1.0);
  vec3 at = p * u_thrown[i];
  uv = at.xy / at.z;
  if (at.z <= 0.0 || uv != clamp(uv, 0.0, 1.0)) return 0.0;
  if (dot(front, u_froms[i] - point) <= 0.0) return 0.0;
  float away = dot(p, u_aways[i]);
  float back = textureLod(u_shadows, vec3(uv.x, 1.0 - uv.y, float(i)), 0.0).r;
  if (away < NEAR || away > NEAR / max(1.0 - back, 1e-6)) return 0.0;
  vec2 inside = min(uv, 1.0 - uv) * 2.0;
  return max(min(inside.x, inside.y), 1e-4);
}
// 隣り合う面を見分けられるだけの、向きで決まる暗い灰色。
vec3 shadeOf(vec3 point) {
  vec3 n = normalize(cross(dFdx(point), dFdy(point)));
  return vec3(0.09 + 0.1 * abs(dot(n, vec3(0.36, 0.48, 0.8))));
}`;

const VENUE_FRAGMENT = `#version 300 es
${REACH}
uniform sampler2D u_image;
uniform bool u_paint;
uniform bool u_shade;
uniform bool u_shadow;
uniform bool u_marks;
uniform vec4 u_source;
// 重なりの受け持ち。自分の番号 (無ければ -1)・ぼかす幅の逆数 (0 なら分ける)・この面に映さない機器。
uniform int u_self;
uniform float u_sharp;
uniform int u_off;
// 補正で絵が裏返っていれば -1。
uniform float u_turn;
in float v_depth;
in vec3 v_at;
in vec3 v_point;
out vec4 color;
${MARKS}
${TINT}
${FADE}
float shareOf(vec3 front) {
  float own = 0.0;
  float most = 0.0;
  int first = u_self;
  float near[MOST];
  for (int i = 0; i < u_count; i++) {
    vec2 uv;
    near[i] = (u_off >> i & 1) == 1 ? 0.0 : reach(i, v_point, front, uv);
    // 自分に届くことは、もう奥行きで決めてある。影の絵の粗さで 0 にしない。
    if (i == u_self) near[i] = max(near[i], 1e-4);
    if (near[i] > most) {
      most = near[i];
      first = i;
    }
  }
  if (u_sharp == 0.0) return first == u_self ? 1.0 : 0.0;
  float all = 0.0;
  for (int i = 0; i < u_count; i++) {
    float part = near[i] > 0.0 ? pow(near[i] / most, u_sharp) : 0.0;
    all += part;
    if (i == u_self) own = part;
  }
  return own / all;
}
void main() {
  // 影の判定用の奥行きは、画素 1 つぶんの傾きだけ奥へずらす。面が自分に影を落とさない。
  float back = u_shadow ? fwidth(v_depth) + v_depth * 0.002 : 0.0;
  if (v_depth < NEAR) discard;
  // 同じ面を 2 回描いたときの丸めの差で欠けないよう、映像はわずかに手前へ置く。
  gl_FragDepth = 1.0 - NEAR / (v_depth * (u_paint ? 0.9995 : 1.0) + back);
  color = vec4(0.0, 0.0, 0.0, 1.0);
  if (!u_paint) {
    if (u_shade) {
      color.rgb = shadeOf(v_point);
    }
    return;
  }
  vec2 uv = v_at.xy / v_at.z;
  if (v_at.z <= 0.0 || uv != clamp(uv, u_source.xy, u_source.xy + u_source.zw))
    discard;
  vec3 front = cross(dFdx(v_point), dFdy(v_point)) * u_turn;
  if (uv == clamp(uv, 0.0, 1.0)) color.rgb = texture(u_image, uv).rgb;
  // 受け持ちを掛ける前に色を変える。後にすると、足した光が重なりの割合からずれる。
  vec3 plain = tinted(color.rgb);
  color.rgb = marked(plain, (uv - u_source.xy) / u_source.zw);
  // 枠線は、ぼかしたふちの上でも見せる。
  if (color.rgb == plain) color.a = softened(vec4(v_point, 1.0));
  // 分けるのは光の量なので、画素の値へ直して掛ける。
  if (u_self >= 0) color.rgb *= pow(shareOf(front), 1.0 / TONE);
}`;

// 模擬投影。機器から見て表を向き、手前に遮る物の無い所に、出力の絵の光を足し合わせる。
const BEAM_FRAGMENT = `#version 300 es
${REACH}
uniform sampler2DArray u_images;
// 層の中で、絵が占める割合。
uniform vec2 u_filled[MOST];
// ディスプレイなら、その画面の番号。プロジェクタは -1。
uniform int u_screens[MOST];
uniform int u_part;
in float v_depth;
in vec3 v_at;
in vec3 v_point;
out vec4 color;
void main() {
  // 表を向いた面だけを描くので、この向きは面の表になる。
  vec3 front = cross(dFdx(v_point), dFdy(v_point));
  // 地の灰色は、光の届く所が目立つよう落とす。
  vec3 base = shadeOf(v_point) * 0.55;
  if (v_depth < NEAR) discard;
  gl_FragDepth = 1.0 - NEAR / v_depth;
  vec3 light = vec3(0.0);
  bool reached = false;
  for (int i = 0; i < u_count; i++) {
    vec2 uv;
    if (u_screens[i] >= 0) {
      if (u_screens[i] != u_part) continue;
      vec3 at = vec4(v_point, 1.0) * u_thrown[i];
      uv = clamp(at.xy / at.z, 0.0, 1.0);
      base = vec3(0.0);
    } else {
      if (reach(i, v_point, front, uv) == 0.0) continue;
      reached = true;
    }
    vec2 at = vec2(uv.x, 1.0 - uv.y) * u_filled[i];
    light += pow(textureLod(u_images, vec3(at, float(i)), 0.0).rgb, vec3(TONE));
  }
  // 光の届く所は、絵が黒くても、届かない所と見分けられるようにする。
  if (reached) base += 0.055;
  color = vec4(pow(pow(base, vec3(TONE)) + light, vec3(1.0 / TONE)), 1.0);
}`;

/** 3 × 3 の部分の行列式。負なら、補正で絵が裏返っている。 */
function turnOf([a, b, c, , d, e, f, , g, h, i]: Matrix34): number {
  return (
    a! * (e! * i! - f! * h!) -
    b! * (d! * i! - f! * g!) +
    c! * (d! * h! - e! * g!)
  );
}

/** 機器ごとに 1 層の、描き込む先。影は奥行きだけ、絵は色と、描く間だけの奥行きとステンシルを持つ。 */
class Layers {
  readonly size: Size;
  readonly count: number;
  readonly #gl: WebGL2RenderingContext;
  readonly #texture: WebGLTexture;
  readonly #frame: WebGLFramebuffer;
  readonly #depth: WebGLRenderbuffer | null = null;
  readonly #attachment: number;

  constructor(
    gl: WebGL2RenderingContext,
    size: Size,
    count: number,
    use: "picture" | "shadow"
  ) {
    this.#gl = gl;
    this.size = size;
    this.count = count;
    const picture = use === "picture";
    this.#attachment = picture ? gl.COLOR_ATTACHMENT0 : gl.DEPTH_ATTACHMENT;
    this.#texture = gl.createTexture();
    this.read(1);
    const kind = gl.TEXTURE_2D_ARRAY;
    // 取り込んだ映像は 0 番に置いたままにする。
    gl.activeTexture(gl.TEXTURE1);
    gl.texStorage3D(
      kind,
      1,
      picture ? gl.RGBA8 : gl.DEPTH_COMPONENT24,
      size.width,
      size.height,
      count
    );
    const filter = picture ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    this.#frame = gl.createFramebuffer();
    if (!picture) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#frame);
    this.#depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.#depth);
    gl.renderbufferStorage(
      gl.RENDERBUFFER,
      gl.DEPTH24_STENCIL8,
      size.width,
      size.height
    );
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_STENCIL_ATTACHMENT,
      gl.RENDERBUFFER,
      this.#depth
    );
  }

  /** `index` 番目の層へ描く。絵は左下に寄せる。 */
  bind(index: number, { width, height }: Size): void {
    const gl = this.#gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#frame);
    gl.framebufferTextureLayer(
      gl.FRAMEBUFFER,
      this.#attachment,
      this.#texture,
      0,
      index
    );
    gl.viewport(0, 0, width, height);
  }

  /** `unit` 番のテクスチャとして読めるようにする。 */
  read(unit: number): void {
    const gl = this.#gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.#texture);
    gl.activeTexture(gl.TEXTURE0);
  }

  remove(): void {
    this.#gl.deleteFramebuffer(this.#frame);
    this.#gl.deleteTexture(this.#texture);
    this.#gl.deleteRenderbuffer(this.#depth);
  }
}

/** 影の絵の大きさ (画素)。台数が多ければ、持てる大きさに抑える。 */
const shadowEdge = (count: number) => (count > 4 ? 1024 : 2048);

/** 画像を読む番号。0 は取り込んだ映像。 */
const IMAGES = 1;
const SHADOWS = 2;

/** 出力 1 つの最終の絵と、それを当てる機器。絵は `paint` が `size` の画素で描く。 */
export interface Lamp {
  readonly size: Size;
  readonly throw: CastThrow;
  paint(): void;
}

/** 模型の全体で奥行きを決めてから、面に置いた映像を描く。 */
export class VenuePass {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #points: WebGLBuffer;
  #beam: WebGLProgram | null = null;
  #mesh: VenueMesh | null = null;
  #shadows: Layers | null = null;
  /** `#shadows` を描いたときの模型と機器。変わるまで描き直さない。 */
  #shadowed: { mesh: VenueMesh; key: string } | null = null;
  readonly #keys = new WeakMap<CastThrow, string>();
  #images: Layers | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#program = link(gl, VENUE_VERTEX, VENUE_FRAGMENT);
    this.#points = gl.createBuffer();
    // 種類の違う画像を同じ番号で読む設定は、使わなくても描けない。
    gl.useProgram(this.#program);
    gl.uniform1i(gl.getUniformLocation(this.#program, "u_shadows"), SHADOWS);
  }

  /** 模型の三角形と、見る位置を渡す。uniform の場所を引く関数を返す。 */
  #use(
    program: WebGLProgram,
    mesh: VenueMesh,
    { matrix, depth }: Pick<OutputView, "matrix" | "depth">,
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

  /** 光を遮る物をすべて描く。 */
  #block({ parts }: VenueMesh, frontOnly: boolean): void {
    const gl = this.#gl;
    for (const { start, count, oneSided } of parts) {
      if (oneSided || frontOnly) gl.enable(gl.CULL_FACE);
      else gl.disable(gl.CULL_FACE);
      gl.drawArrays(gl.TRIANGLES, start, count);
    }
  }

  #keyOf(thrown: CastThrow): string {
    const known = this.#keys.get(thrown);
    if (known !== undefined) return known;
    const key = JSON.stringify([thrown.matrix, thrown.depth, thrown.part]);
    this.#keys.set(thrown, key);
    return key;
  }

  /** 機器から見て、いちばん手前の物までの奥行きを描いておく。描き込む先は変わる。 */
  #shadow(mesh: VenueMesh, throws: readonly CastThrow[]): void {
    const key = throws.map((thrown) => this.#keyOf(thrown)).join();
    if (this.#shadowed?.mesh === mesh && this.#shadowed.key === key) return;
    const gl = this.#gl;
    const edge = shadowEdge(throws.length);
    const size = { width: edge, height: edge };
    if (this.#shadows?.count !== throws.length) {
      this.#shadows?.remove();
      this.#shadows = new Layers(gl, size, throws.length, "shadow");
    }
    // 描き込む先を、読む先にもしない。
    gl.activeTexture(gl.TEXTURE0 + SHADOWS);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    throws.forEach((thrown, index) => {
      this.#shadows!.bind(index, size);
      if (thrown.from === null) {
        // ディスプレイの光は、どこにも当たらない。
        gl.clearDepth(0);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.clearDepth(1);
        return;
      }
      const at = this.#use(this.#program, mesh, thrown, {
        width: 1,
        height: 1,
      });
      gl.uniform1i(at("u_paint"), 0);
      gl.uniform1i(at("u_shadow"), 1);
      gl.uniform1i(at("u_shade"), 0);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.frontFace(gl.CCW);
      this.#block(mesh, false);
    });
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    this.#shadowed = { mesh, key };
  }

  /** 描く前に、要る影をそろえる。描き込む先が変わるので、呼ぶ側はこの後に描き込む先を決める。 */
  prepare({ mesh, share }: Venue): void {
    if (share) this.#shadow(mesh, share.throws);
  }

  /** `reach` が読む値を渡す。 */
  #aim(
    at: (name: string) => WebGLUniformLocation | null,
    throws: readonly CastThrow[]
  ): void {
    const gl = this.#gl;
    gl.uniform1i(at("u_count"), throws.length);
    gl.uniformMatrix3x4fv(
      at("u_thrown"),
      false,
      throws.flatMap(({ matrix }) => matrix)
    );
    gl.uniform4fv(
      at("u_aways"),
      throws.flatMap(({ depth }) => depth)
    );
    gl.uniform3fv(
      at("u_froms"),
      throws.flatMap(({ from }) => from ?? [0, 0, 0])
    );
    gl.uniform1i(at("u_shadows"), SHADOWS);
    this.#shadows!.read(SHADOWS);
  }

  /** 模擬投影で当てる絵を、機器ごとに描いておく。描き込む先は変わる。 */
  develop(mesh: VenueMesh, lamps: readonly Lamp[]): void {
    const gl = this.#gl;
    const size = {
      width: Math.max(...lamps.map((lamp) => lamp.size.width)),
      height: Math.max(...lamps.map((lamp) => lamp.size.height)),
    };
    const { width, height } = this.#images?.size ?? {};
    if (
      width !== size.width ||
      height !== size.height ||
      this.#images?.count !== lamps.length
    ) {
      this.#images?.remove();
      this.#images = new Layers(gl, size, lamps.length, "picture");
    }
    gl.activeTexture(gl.TEXTURE0 + IMAGES);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    gl.activeTexture(gl.TEXTURE0);
    this.#shadow(
      mesh,
      lamps.map((lamp) => lamp.throw)
    );
    lamps.forEach((lamp, index) => {
      this.#images!.bind(index, lamp.size);
      lamp.paint();
    });
  }

  /** 会場に、機器の光をすべて足して見せる。先に `develop` で絵をそろえる。 */
  light(
    { mesh, matrix, depth }: Venue,
    output: Size,
    lamps: readonly Lamp[]
  ): void {
    const gl = this.#gl;
    const { size } = this.#images!;
    this.#beam ??= link(gl, VENUE_VERTEX, BEAM_FRAGMENT);
    const at = this.#use(this.#beam, mesh, { matrix, depth }, output);
    this.#aim(
      at,
      lamps.map((lamp) => lamp.throw)
    );
    gl.uniform1i(at("u_images"), IMAGES);
    this.#images!.read(IMAGES);
    gl.uniform2fv(
      at("u_filled"),
      lamps.flatMap((lamp) => [
        lamp.size.width / size.width,
        lamp.size.height / size.height,
      ])
    );
    const screens = lamps.map((lamp) => lamp.throw.part ?? -1);
    gl.uniform1iv(at("u_screens"), screens);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.frontFace(gl.CCW);
    gl.uniform1i(at("u_part"), -1);
    this.#block(mesh, true);
    // ディスプレイの画面は、出している絵に描き替える。
    for (const screen of screens) {
      const part = mesh.parts[screen];
      if (part === undefined) continue;
      gl.uniform1i(at("u_part"), screen);
      gl.drawArrays(gl.TRIANGLES, part.start, part.count);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  draw(
    { mesh, matrix, depth, alone, draws, clip, shade, share }: Venue,
    output: Size,
    marks = false,
    tint?: Tint
  ): void {
    const gl = this.#gl;
    const { parts } = mesh;
    const at = this.#use(this.#program, mesh, { matrix, depth }, output);
    gl.uniform1i(at("u_shadow"), 0);
    gl.uniform1i(at("u_marks"), marks ? 1 : 0);
    setTint(gl, this.#program, tint);
    const turned = turnOf(matrix) < 0;
    gl.uniform1i(at("u_self"), share?.self ?? -1);
    if (share) {
      this.#aim(at, share.throws);
      gl.uniform1f(at("u_sharp"), share.width === 0 ? 0 : 1 / share.width);
      gl.uniform1f(at("u_turn"), turned ? -1 : 1);
    }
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
      gl.frontFace(turned ? gl.CW : gl.CCW);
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
    for (const { part, place, source, fade } of draws) {
      const { start, count } = parts[part] ?? {};
      if (start === undefined || count === undefined) continue;
      if (alone !== null && part !== alone) continue;
      gl.uniformMatrix3x4fv(at("u_place"), false, place);
      if (share)
        gl.uniform1i(
          at("u_off"),
          share.off.reduce(
            (bits, off, i) => (off.includes(part) ? bits | (1 << i) : bits),
            0
          )
        );
      gl.uniform4f(
        at("u_source"),
        source.x,
        source.y,
        source.width,
        source.height
      );
      drawFaded(gl, at("u_fade"), fade, () =>
        gl.drawArrays(gl.TRIANGLES, start, count)
      );
    }
    for (const test of [gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST])
      gl.disable(test);
  }
}
