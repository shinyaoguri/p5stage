import {
  checkBuiltWeb,
  checkEnvironments,
  checkRelease,
  readConfig,
  readEnvironments,
} from "./environments.ts";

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
    (mode !== "--built" && mode !== "--ready")
  ) {
    throw new Error(
      "使い方: node scripts/check-environments.ts [--built|--ready dev|beta]"
    );
  }
  checkEnvironments(configs);
  checkBuiltWeb(
    configs[target].web,
    readConfig("web/dist/server/wrangler.json")
  );
  if (mode === "--ready") checkRelease(configs, target, process.env);
  console.log("OK:", mode, target);
}
