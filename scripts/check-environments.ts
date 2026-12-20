import { execFileSync } from "node:child_process";
import {
  checkBuiltWeb,
  checkDeploymentBranch,
  checkEnvironments,
  checkRelease,
  readConfig,
  readEnvironments,
} from "./environments.ts";

// 開設時の読み取り専用検査。手元の環境変数で欠けた GitHub の値を補わない。
function githubRefs(target: "dev" | "beta") {
  const base = "repos/shinyaoguri/p5stage/environments/" + target;
  const read = (path: string) =>
    JSON.parse(
      execFileSync("gh", ["api", "--hostname", "github.com", base + path], {
        encoding: "utf8",
      })
    );
  checkDeploymentBranch(target, read(""), read("/deployment-branch-policies"));
  const refs: Record<string, string> = {};
  for (const key of [
    "DEPLOY_ENVIRONMENT",
    "DEPLOY_DATABASE_ID",
    "DEPLOY_OAUTH_CLIENT_ID",
    "DEPLOY_TOKEN_NAME",
  ]) {
    refs[key] = read("/variables/" + key).value;
  }
  return refs;
}

const configs = readEnvironments();
const args = process.argv.slice(2);
if (args.length === 0) {
  checkEnvironments(configs);
  console.log(
    "OK: 3環境の設定を照合しました（未発行の ID を許す構成検査のみ）"
  );
} else {
  const [mode, target] = args;
  if (
    args.length !== 2 ||
    (target !== "dev" && target !== "beta") ||
    (mode !== "--built" && mode !== "--ready" && mode !== "--github")
  ) {
    throw new Error(
      "使い方: node scripts/check-environments.ts [--built|--ready|--github dev|beta]"
    );
  }
  checkEnvironments(configs);
  checkBuiltWeb(
    configs[target].web,
    readConfig("web/dist/server/wrangler.json")
  );
  if (mode === "--ready") checkRelease(configs, target, process.env);
  if (mode === "--github") checkRelease(configs, target, githubRefs(target));
  console.log("OK:", mode, target);
}
