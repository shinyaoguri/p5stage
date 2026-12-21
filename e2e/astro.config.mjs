// Playwright のローカルビルドだけで公開段階を差し替える。配信用の設定には含めない。
import { fileURLToPath } from "node:url";
import config from "../apps/web/astro.config.mjs";

config.vite.plugins.push({
  name: "stage-release-fixture",
  enforce: "pre",
  resolveId(source, importer) {
    if (source === "./context" && importer?.endsWith("/lib/release/access.ts"))
      return fileURLToPath(
        new URL("./fixtures/release-context.ts", import.meta.url)
      );
  },
});
export default config;
