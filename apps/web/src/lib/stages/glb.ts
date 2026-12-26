import { MODEL_BYTES, StageError } from "./model";

function check(value: unknown): asserts value {
  if (!value)
    throw new StageError({
      ja: "外部参照のない静的な GLB 2.0 を選んでください（20MB・30万三角形まで）",
      en: "Choose a static, self-contained GLB 2.0 file (up to 20 MB and 300,000 triangles)",
    });
}
function objects(list: unknown): Record<string, unknown>[] {
  check(
    Array.isArray(list) &&
      list.every((x) => x && typeof x === "object" && !Array.isArray(x))
  );
  return list;
}
function count(n: unknown) {
  check(typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
  return n;
}
// Worker と描画側の両方で、ローダーに渡す前にファイルの境界・外部参照・展開量を検査する。
export function validateGlb(bytes: Uint8Array) {
  check(bytes.length >= 28 && bytes.length <= MODEL_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const word = (offset: number) => view.getUint32(offset, true);
  check(
    word(0) === 0x46546c67 &&
      word(4) === 2 &&
      word(8) === bytes.length &&
      word(16) === 0x4e4f534a
  );
  const end = 20 + word(12);
  check(
    end % 4 === 0 &&
      end + 8 <= bytes.length &&
      word(end + 4) === 0x004e4942 &&
      end + 8 + word(end) === bytes.length
  );
  let doc;
  try {
    doc = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(20, end))
    );
  } catch {
    throw new StageError({
      ja: "GLB の構造を読み取れません",
      en: "The GLB's structure can't be read",
    });
  }
  check(
    doc?.asset?.version === "2.0" &&
      !doc.skins?.length &&
      !doc.animations?.length &&
      !doc.extensionsRequired?.length
  );
  const buffers = objects(doc.buffers);
  const buf = buffers[0];
  check(
    buffers.length === 1 &&
      buf &&
      buf.uri === undefined &&
      count(buf.byteLength) <= word(end)
  );
  const views = objects(doc.bufferViews);
  for (const v of views)
    check(
      v.buffer === 0 &&
        count(v.byteOffset ?? 0) + count(v.byteLength) <=
          count(buf.byteLength) &&
        !v.extensions
    );
  for (const image of objects(doc.images ?? [])) {
    check(
      !("uri" in image) &&
        views[count(image.bufferView)] &&
        ["image/png", "image/jpeg", "image/webp"].includes(
          String(image.mimeType)
        )
    );
  }
  const accessors = objects(doc.accessors);
  let values = 0;
  for (const a of accessors) {
    const v = views[count(a.bufferView)];
    values += count(a.count);
    check(
      v &&
        !a.sparse &&
        count(a.count) <= count(v.byteLength) &&
        values <= 12000000
    );
  }
  const sizes = objects(doc.meshes).map((m) => {
    let vertices = 0;
    for (const p of objects(m.primitives)) {
      check((p.mode ?? 4) === 4 && !p.targets && !p.extensions);
      const pos =
        accessors[
          count((p.attributes as Record<string, unknown> | undefined)?.POSITION)
        ];
      check(pos?.type === "VEC3");
      vertices += count(
        p.indices === undefined ? pos.count : accessors[count(p.indices)]?.count
      );
    }
    check(vertices > 0 && vertices % 3 === 0);
    return vertices;
  });
  const nodes = objects(doc.nodes);
  const scenes = objects(doc.scenes);
  const roots = scenes[count(doc.scene ?? 0)]?.nodes;
  check(Array.isArray(roots) && nodes.length <= 4096);
  let vertices = 0;
  const seen = new Set<number>();
  function visit(index: number, depth: number) {
    const node = nodes[index];
    check(depth < 128 && node && !seen.has(index) && !node.extensions);
    seen.add(index);
    if (node.mesh !== undefined) vertices += count(sizes[count(node.mesh)]);
    const children = node.children ?? [];
    check(Array.isArray(children));
    for (const child of children) visit(count(child), depth + 1);
  }
  for (const root of roots) visit(count(root), 0);
  check(vertices > 0 && vertices <= 900000);
}
