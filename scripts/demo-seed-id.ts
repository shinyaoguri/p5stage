/**
 * デモ (#1607) の見本の版。D1 の移行と見本の定義の中身から決まり、どれかが変わると変わる。
 * デモのデータはこの名前の入れ物に入るので、移行を足した PR は新しいデータから始まる。
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export const MIGRATIONS_DIR = here("../apps/web/migrations/");
const SOURCES = [MIGRATIONS_DIR, here("samples/"), here("demo-seed.ts")];

function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .sort()
    .flatMap((name) => filesUnder(join(path, name)));
}

export function demoSeedId(): string {
  const hash = createHash("sha256");
  for (const file of SOURCES.flatMap(filesUnder))
    hash.update(readFileSync(file));
  return hash.digest("hex").slice(0, 16);
}
