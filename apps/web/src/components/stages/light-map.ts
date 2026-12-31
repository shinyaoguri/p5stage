/** プロジェクタの光が、模型のどこに届くか (#1629)。機器ごとの深度を 1 枚に並べ、面を塗るときに見比べる。 */
import * as THREE from "three";
import type { Optics } from "../../lib/stages/calibrate";
import { MAX_OUTPUTS } from "../../lib/stages/model";

/** これより手前の物は、光を遮らない (m)。天井に吊った台の光を、その天井で止めない。 */
export const LIGHT_NEAR = 0.05;
/** 深度を並べる、1 辺の台数と画素。 */
const ACROSS = 4;
const TILE = 512;

/**
 * `lightAt(i, at, n)` は、点 `at` (面の向きは `n`) に `i` 番目の出力の光が届けば true。
 */
export const LIGHT_GLSL = /* glsl */ `
  uniform float uOn[${MAX_OUTPUTS}];
  uniform mat4 uThrow[${MAX_OUTPUTS}];
  uniform vec3 uLens[${MAX_OUTPUTS}];
  uniform sampler2D uDepth;
  uniform float uNear;
  uniform float uFar;

  float depthOf(float z) {
    return 2.0 * uNear * uFar / (uFar + uNear - (z * 2.0 - 1.0) * (uFar - uNear));
  }

  bool lightAt(int i, vec3 at, vec3 n) {
    if (uOn[i] < 0.5 || dot(n, normalize(uLens[i] - at)) <= 0.02) return false;
    vec4 c = uThrow[i] * vec4(at, 1.0);
    if (c.w <= 0.0) return false;
    vec3 ndc = c.xyz / c.w;
    if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) return false;
    vec2 tile = vec2(float(i % ${ACROSS}), float(i / ${ACROSS}));
    vec2 uv = (tile + clamp(ndc.xy * 0.5 + 0.5, 0.001, 0.999)) / ${ACROSS}.0;
    float here = depthOf(ndc.z * 0.5 + 0.5);
    return here <= depthOf(texture2D(uDepth, uv).r) + 0.03 + 0.02 * here;
  }`;

/** プロジェクタのレンズから見るカメラ。 */
export function lensCamera(
  { pos, rot, width, height, throwRatio, shiftV }: Optics,
  far: number
): THREE.PerspectiveCamera {
  const half = height / width / (2 * throwRatio);
  const camera = new THREE.PerspectiveCamera(
    THREE.MathUtils.radToDeg(2 * Math.atan(half)),
    width / height,
    LIGHT_NEAR,
    far
  );
  camera.position.set(...pos);
  camera.rotation.set(...rot, "YXZ");
  camera.updateProjectionMatrix();
  camera.projectionMatrix.elements[9] = 2 * shiftV;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld(true);
  return camera;
}

export class LightMap {
  readonly uniforms;
  /** 出力の並びの番号で引く。ディスプレイなど、光を投げない出力は無い。 */
  readonly cameras: ReadonlyMap<number, THREE.PerspectiveCamera>;
  readonly #atlas: THREE.WebGLRenderTarget;
  readonly #material = new THREE.MeshBasicMaterial({ colorWrite: false });

  constructor(cameras: ReadonlyMap<number, THREE.PerspectiveCamera>) {
    this.cameras = cameras;
    const side = ACROSS * TILE;
    const depth = new THREE.DepthTexture(side, side);
    this.#atlas = new THREE.WebGLRenderTarget(side, side, {
      depthTexture: depth,
    });
    this.#atlas.scissorTest = true;
    // 全部の面をこの 1 つで描くので、光を遮る向きは面ごとに直前で写す。
    this.#material.onBeforeRender = (_r, _s, _c, _g, object) => {
      const { material } = object as THREE.Mesh<
        THREE.BufferGeometry,
        THREE.Material
      >;
      this.#material.side = material.shadowSide ?? THREE.FrontSide;
    };
    const slots = Array.from({ length: MAX_OUTPUTS }, (_, i) => cameras.get(i));
    this.uniforms = {
      uOn: { value: slots.map((camera) => (camera ? 1 : 0)) },
      uThrow: {
        value: slots.map((camera) =>
          camera
            ? camera.projectionMatrix
                .clone()
                .multiply(camera.matrixWorldInverse)
            : new THREE.Matrix4()
        ),
      },
      uLens: {
        value: slots.map((camera) => camera?.position ?? new THREE.Vector3()),
      },
      uDepth: { value: depth },
      uNear: { value: LIGHT_NEAR },
      uFar: { value: [...cameras.values()][0]?.far ?? 1 },
    };
  }

  /** `scene` には、光を遮る面だけを入れて渡す。 */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
    scene.overrideMaterial = this.#material;
    for (const [i, camera] of this.cameras) {
      const { viewport, scissor } = this.#atlas;
      viewport.set(
        (i % ACROSS) * TILE,
        Math.floor(i / ACROSS) * TILE,
        TILE,
        TILE
      );
      scissor.copy(viewport);
      renderer.setRenderTarget(this.#atlas);
      renderer.clear();
      renderer.render(scene, camera);
    }
    renderer.setRenderTarget(null);
    scene.overrideMaterial = null;
  }
}
