/**
 * D1 の版・素材参照台帳の容量と、保存・片付けの書き込み行数を手元の SQLite で再現する
 * (`npm run measure:d1` — #798 / ADR 0157)。
 *
 *   npm run measure:d1                               # 200 作品 × 150 版 × 5 日 (2 分ほど)
 *   npm run measure:d1 -- --sketches 20              # 小さく速く (ページの端数で値が揺れる)
 *   npm run measure:d1 -- --json > before.json       # 結果を残して比べる
 *
 * 現行のマイグレーションをすべて当てた SQLite に、素材 0・2・10 点、素材集合の再利用・差し替えて
 * 戻す・毎版差し替え、固定版あり・なしの組ごとに保存を流し、日の終わりごとに片付け (最新 N 版と
 * 止めた版を残す) を回す。保存と片付けは本体のコードそのもの。比べる形と数え方は
 * `scripts/d1-capacity.ts` の冒頭。本番の D1 には触らない。
 */

import { parseArgs } from "node:util";

import {
  ledgerBytes,
  loadLedgerCode,
  runScenario,
  scenarioLabel,
  scenarioMatrix,
  SHAPE_LABELS,
  type Capacity,
  type MigrationResult,
  type ScenarioResult,
  type Shape,
  type ShapeResult,
} from "./d1-capacity.ts";

const { values } = parseArgs({
  options: {
    sketches: { type: "string", default: "200" },
    versions: { type: "string", default: "150" },
    days: { type: "string", default: "5" },
    json: { type: "boolean", default: false },
  },
});
const positive = (name: "sketches" | "versions" | "days") => {
  const value = Number(values[name]);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--${name} は 1 以上の整数: ${values[name]}`);
  }
  return value;
};
const sketches = positive("sketches");
const versions = positive("versions");
const days = Math.min(positive("days"), versions);

const code = await loadLedgerCode();
const results: ScenarioResult[] = [];
for (const scenario of scenarioMatrix({ sketches, versions, days })) {
  if (!values.json) console.error(`${scenarioLabel(scenario)} …`);
  results.push(await runScenario(code, scenario));
}

if (values.json) {
  process.stdout.write(
    `${JSON.stringify(
      { sketches, versions, days, retention: code.retention, results },
      (_, value: unknown) =>
        value instanceof Map ? Object.fromEntries(value) : value,
      2
    )}\n`
  );
} else {
  report();
}

function report(): void {
  const shapes = results[0]?.shapes.map((shape) => shape.shape) ?? [];
  const pageSize = results[0]?.shapes[0]?.saved.pageSize ?? 0;
  const out = (line = "") => console.log(line);
  const kb = (bytes: number) => (bytes / 1000).toFixed(1);
  const mb = (pages: number) => ((pages * pageSize) / 1_000_000).toFixed(2);
  const num = (value: number | null, digits = 1) =>
    value === null ? "—" : value.toFixed(digits).replace(/\.0+$/, "");
  const perSketch = (capacity: Capacity) =>
    kb(ledgerBytes(capacity) / sketches);
  const shapeOf = (result: ScenarioResult, shape: Shape): ShapeResult => {
    const found = result.shapes.find((entry) => entry.shape === shape);
    if (found === undefined) throw new Error(`形が無い: ${shape}`);
    return found;
  };
  const header = (first: string, columns: readonly string[]) => {
    out(`| ${first} | ${columns.join(" | ")} |`);
    out(`|---|${columns.map(() => "---:").join("|")}|`);
  };
  const shapeColumns = shapes.map((shape) => SHAPE_LABELS[shape]);

  out(`# D1 の台帳の容量と書き込み行数`);
  out();
  out(
    `${sketches} 作品 × ${versions} 版を ${days} 日に分けて保存し、日の終わりごとに片付ける ` +
      `(最新 ${code.retention} 版と止めた版を残す)。` +
      `ページ ${pageSize} バイト。KB・MB は 10 進。`
  );
  out();
  out(`## 台帳の容量 (KB / 作品。索引込み)`);
  out();
  out(`最後の片付けの後。かっこ内はその直前。`);
  out();
  header("組", shapeColumns);
  for (const result of results) {
    const cells = shapes.map((shape) => {
      const entry = shapeOf(result, shape);
      return `${perSketch(entry.retained)} (${perSketch(entry.saved)})`;
    });
    out(`| ${scenarioLabel(result.scenario)} | ${cells.join(" | ")} |`);
  }
  out();
  out(`## 現行の内訳 (片付けた後)`);
  out();
  out(`行数は 1 作品あたり、B / 行は表と索引の木の和を行数で割ったもの。`);
  out();
  header("組", [
    "gist_revisions 行",
    "B / 行",
    "blob_refs 行",
    "B / 行",
    "gist_blobs 行",
    "gist_save_months 行",
  ]);
  for (const result of results) {
    const tables = shapeOf(result, "current").retained.tables;
    const table = (name: string) =>
      tables.find((entry) => entry.table === name);
    const rows = (name: string) => num((table(name)?.rows ?? 0) / sketches);
    const perRow = (name: string) => {
      const entry = table(name);
      return entry === undefined || entry.rows === 0
        ? "—"
        : num(entry.bytes / entry.rows, 0);
    };
    out(
      `| ${scenarioLabel(result.scenario)} | ${rows("gist_revisions")} | ${perRow("gist_revisions")} | ${rows("blob_refs")} | ${perRow("blob_refs")} | ${rows("gist_blobs")} | ${rows("gist_save_months")} |`
    );
  }
  out();
  out(`## 保存 1 回の書き込み行数`);
  out();
  out(
    `最後の 10 版の平均。かっこ内は 1 版目。キー短縮は行 ID なしと同じ行数 (書けるコードが無いので —)。`
  );
  out();
  header("組", shapeColumns);
  for (const result of results) {
    const cells = shapes.map((shape) => {
      const entry = shapeOf(result, shape);
      return entry.steadySaveWrites === null
        ? "—"
        : `${num(entry.steadySaveWrites)} (${num(entry.firstSaveWrites)})`;
    });
    out(`| ${scenarioLabel(result.scenario)} | ${cells.join(" | ")} |`);
  }
  out();
  out(`## 片付けの書き込み行数`);
  out();
  out(
    `全作品を 1 周したときの台帳の書き込み (続きの位置 gc_state を除く) / 消した版。`
  );
  out();
  header("組", shapeColumns);
  for (const result of results) {
    const cells = shapes.map((shape) => {
      const entry = shapeOf(result, shape);
      return entry.retainWrites === null
        ? "—"
        : `${entry.retainWrites} / ${entry.removed}`;
    });
    out(`| ${scenarioLabel(result.scenario)} | ${cells.join(" | ")} |`);
  }
  out();
  out(`## 行 ID なしへの移行と切り戻し`);
  out();
  out(
    `片付けた後の現行の DB で、2 表を作り直す。ファイルの MB は空きページを含む ` +
      `(消した表の跡は VACUUM するまで残る)。書き込みは行を写す分 + 索引を作る行。`
  );
  out();
  header("組", [
    "前 MB",
    "移行の最大 MB",
    "移行後 MB (空き)",
    "移行の書き込み",
    "切り戻しの最大 MB",
    "切り戻しの書き込み",
  ]);
  const writes = (migration: MigrationResult) =>
    `${migration.copyWrites} + ${migration.indexRows}`;
  for (const result of results) {
    const { migration, rollback } = result;
    out(
      `| ${scenarioLabel(result.scenario)} | ${mb(migration.beforePages)} | ${mb(migration.peakPages)} | ${mb(migration.afterPages)} (${mb(migration.afterFreePages)}) | ${writes(migration)} | ${mb(rollback.peakPages)} | ${writes(rollback)} |`
    );
  }
}
