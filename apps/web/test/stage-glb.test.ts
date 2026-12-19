import { expect, it } from "vitest";
import { validateGlb } from "../src/lib/stages/glb";
import { MODEL_BYTES } from "../src/lib/stages/model";
function glb(extra: object = {}) {
  const utf8 = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [
        { bufferView: 0, count: 3, type: "VEC3", componentType: 5126 },
      ],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      ...extra,
    })
  );
  const n = Math.ceil(utf8.length / 4) * 4;
  const b = new Uint8Array(28 + n + 36);
  b.fill(32, 20, 20 + n);
  b.set(utf8, 20);
  new Uint32Array(b.buffer, 0, 5).set([0x46546c67, 2, b.length, n, 0x4e4f534a]);
  new Uint32Array(b.buffer, 20 + n, 2).set([36, 0x004e4942]);
  return b;
}
it("自己完結の静的な GLB だけを通す", () => {
  expect(() => validateGlb(glb())).not.toThrow();
  for (const invalid of [
    glb().subarray(0, 40),
    new Uint8Array(MODEL_BYTES + 1),
    glb({ images: [{ uri: "texture.jpg" }] }),
    glb({ buffers: [{ uri: "other.bin", byteLength: 36 }] }),
    glb({ nodes: [{ children: [0] }] }),
    glb({ accessors: [{ count: 1e10 }] }),
  ])
    expect(() => validateGlb(invalid)).toThrow();
});
