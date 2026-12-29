import { fileURLToPath } from "node:url";

import type { Plugin } from "vite";

const APP = fileURLToPath(new URL("../src/", import.meta.url));
const DEMO = `${APP}demo/`;

/** 本体のコードが読む `cloudflare:workers` を、デモの入れ物に差し替える。 */
export function demoBindings(): Plugin {
  return {
    name: "p5stage-demo-bindings",
    enforce: "pre",
    resolveId(source, importer) {
      if (
        source === "cloudflare:workers" &&
        importer?.startsWith(APP) &&
        !importer.startsWith(DEMO)
      )
        return `${DEMO}cloudflare-workers.ts`;
    },
  };
}
