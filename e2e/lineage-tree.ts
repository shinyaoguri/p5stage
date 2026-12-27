/** 系譜の木 (`LineageTree.astro` — #1372) を、画面の入れ子のリストのとおりに読む。 */

import type { Locator } from "@playwright/test";

/** `[作品の ID, ...派生の木]`。 */
export type Lineage = [string, ...Lineage[]];

export function lineageOf(scope: Locator): Promise<Lineage> {
  return scope.locator(".lineage-root > .lineage-item").evaluate((root) => {
    const read = (item: Element): Lineage => [
      (item as HTMLElement).dataset.lineageWork ?? "",
      ...[...item.querySelectorAll(":scope > ul > li")].map(read),
    ];
    return read(root);
  });
}
