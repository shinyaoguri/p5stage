/**
 * PR のデモ (#1607) に入れる見本を、web のビルド成果物の中に 1 つの JSON で書き出す。
 *
 * 中身は `npm run seed:samples` と同じ。デモの Durable Object (apps/web/src/demo/store.ts) が、
 * 空のときに 1 度だけ読む。`scripts/demo.ts` が web のビルドの後に呼ぶ。
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { DemoSeed } from "../apps/web/src/demo/seed.ts";
import { MIGRATIONS_DIR } from "./demo-seed-id.ts";
import { SAMPLE_SKETCHES } from "./samples/catalog.ts";
import {
  sampleGists,
  sampleObjects,
  sampleSql,
  sampleTemplate,
  sampleThumbnailKey,
} from "./samples/plan.ts";
import { captureThumbnails } from "./seed-samples.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export async function writeDemoSeed(output: string): Promise<void> {
  const shared = JSON.parse(
    readFileSync(here("../packages/shared/package.json"), "utf8")
  ) as { devDependencies: { p5: string } };
  const p5Version = shared.devDependencies.p5;
  const template = sampleTemplate(p5Version);
  const readSketch = (file: string) =>
    readFileSync(here(`samples/sketches/${file}`), "utf8");
  const contents = sampleObjects(template, readSketch);
  const current = SAMPLE_SKETCHES.map((sketch) =>
    contents.filter((one) => one.sketchId === sketch.id).at(-1)!
  );

  const work = mkdtempSync(join(tmpdir(), "p5stage-demo-"));
  try {
    const shots = await captureThumbnails(
      work,
      current,
      `https://cdn.jsdelivr.net/npm/p5@${p5Version}/lib/p5.min.js`
    );
    const seed: DemoSeed = {
      sql: [
        ...readdirSync(MIGRATIONS_DIR)
          .filter((name) => name.endsWith(".sql"))
          .sort()
          .map((name) => readFileSync(join(MIGRATIONS_DIR, name), "utf8")),
        sampleSql(Date.now(), new Set(shots.keys())),
      ],
      objects: [
        ...contents.map((one) => ({
          key: `gists/${one.gistId}/${one.revision}.json`,
          type: "application/json",
          base64: Buffer.from(JSON.stringify(one.files)).toString("base64"),
        })),
        ...current
          .filter((one) => shots.has(one.sketchId))
          .map((one) => ({
            key: sampleThumbnailKey(one),
            type: "image/png",
            base64: readFileSync(shots.get(one.sketchId)!).toString("base64"),
          })),
      ],
      gists: sampleGists(template, readSketch).map((gist) => ({
        id: gist.gistId,
        version: gist.revision,
        ownerId: gist.owner.id,
        ownerLogin: gist.owner.login,
        description: gist.description,
        isPublic: gist.isPublic,
        files: gist.files,
      })),
    };
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, JSON.stringify(seed));
    console.log(
      `見本を書き出しました: 作品 ${current.length} 点・サムネイル ${shots.size} 枚`
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
