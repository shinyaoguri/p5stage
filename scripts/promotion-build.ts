/** #1162 対象コミットの設定と生成物を記録する。実 DB には接続しない。 */
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  checkBuiltWeb,
  checkEnvironments,
  readConfig,
  readEnvironments,
} from "./environments.ts";

function fingerprint(paths: string[]) {
  const hash = createHash("sha256");
  for (const file of [...paths].sort()) {
    hash.update(
      file +
        "\0" +
        createHash("sha256").update(readFileSync(file)).digest("hex") +
        "\n"
    );
  }
  return hash.digest("hex");
}
function files(directory: string) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
}
export function migrate(directory: string) {
  const sql = files(directory)
    .filter((p) => p.endsWith(".sql"))
    .sort();
  if (!sql.length) throw Error("移行ファイルがありません");
  const db = new DatabaseSync(":memory:");
  try {
    for (const file of sql) db.exec(readFileSync(file, "utf8"));
  } finally {
    db.close();
  }
  return sql;
}

function main() {
  const target = process.argv[2];
  const sha = process.env.GITHUB_SHA;
  if (
    !sha ||
    !/^[0-9a-f]{40}$/.test(sha) ||
    (target !== "dev" && target !== "beta" && target !== "production")
  )
    throw Error("候補の SHA と検査対象が必要です");
  const configs = readEnvironments();
  checkEnvironments(configs);
  const { web, preview } = configs[target];
  checkBuiltWeb(web, readConfig("web/dist/server/wrangler.json"));
  const output = files("apps/web/dist");
  if (
    !output.some(
      (p) => p.endsWith(".mjs") && readFileSync(p, "utf8").includes(sha)
    )
  )
    throw Error("生成物に候補の SHA がありません");
  const client = files("apps/preview/dist/client");
  if (!client.length) throw Error("実行環境のクライアントがありません");
  const suffix = target === "production" ? "" : "." + target;
  const settings = [
    "apps/web/wrangler" + suffix + ".jsonc",
    "apps/preview/wrangler" + suffix + ".jsonc",
    "package-lock.json",
  ];
  const migrations = migrate("apps/web/migrations");
  if (target === "production") {
    settings.push("apps/stats/wrangler.jsonc");
    migrations.push(...migrate("apps/stats/migrations"));
  }
  const report = [
    "### " + target + " のビルドと空の SQLite での移行検査",
    "- Worker: " + web.name + " / " + preview.name,
    "- ソース: `" + sha + "`",
    "- 設定と依存関係: `" + fingerprint(settings) + "`",
    "- web と preview クライアント: `" +
      fingerprint([...output, ...client]) +
      "`",
    "- 移行 SQL (" +
      migrations.length +
      " 件): `" +
      fingerprint(migrations) +
      "`",
    "",
  ].join("\n");
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
