/** 「新しいコレクション」(#1526)。押したらすぐ作り、そのページで名前を付けてもらう。 */

import { pagePath } from "../ui/page-locale";
import { sendJson } from "../studios/studio-forms";

import { EDIT_PARAM } from "./edit-collection";

export function startNewCollection(root: ParentNode): void {
  const button = root.querySelector<HTMLButtonElement>("[data-new-collection]");
  const error = root.querySelector<HTMLElement>("[data-new-collection-error]");
  if (button === null || error === null) return;
  button.addEventListener("click", () => {
    void (async () => {
      button.disabled = true;
      error.textContent = "";
      const result = await sendJson("/api/collections", "POST", {
        title: button.dataset.newCollection,
      });
      if (result.ok) {
        location.assign(`${pagePath(String(result.body.path))}?${EDIT_PARAM}`);
        return;
      }
      error.textContent = result.message;
      button.disabled = false;
    })();
  });
  button.disabled = false;
}
