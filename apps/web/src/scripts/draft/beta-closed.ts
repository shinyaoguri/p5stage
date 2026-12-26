/** 閉じた Beta の `/edit` の動き (#1236)。画面は `pages/beta-closed.astro`。 */

import { environmentOrigins } from "@p5stage/shared";

import { betaMessages } from "../../lib/i18n/beta";
import { pageLocale } from "../ui/page-locale";
import { draftsZip, listDrafts } from "./draft-export";

const t = betaMessages(pageLocale());

const element = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`#${id} がありません`);
  return found as T;
};

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // 押した直後に無効にすると、保存が始まらないブラウザがある。
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function startBetaClosed(): Promise<void> {
  const status = element("beta-closed-status");
  const save = element<HTMLButtonElement>("beta-closed-save");
  const production =
    environmentOrigins("production").PUBLIC_WEB_ORIGIN +
    "/edit" +
    location.search;
  element<HTMLAnchorElement>("beta-closed-production").href = production;

  let found: Awaited<ReturnType<typeof listDrafts>>;
  try {
    found = await listDrafts();
  } catch {
    status.textContent = t.checkFailed;
    return;
  }
  const { drafts, unreadable } = found;
  if (drafts.length === 0 && unreadable === 0) {
    location.replace(production);
    return;
  }
  status.textContent = unreadable === 0 ? "" : t.unreadableDrafts(unreadable);
  if (drafts.length === 0) return;

  const list = element("beta-closed-list");
  for (const { draft } of drafts) {
    const item = document.createElement("li");
    item.textContent = `${draft.title ?? t.untitled} (${new Date(draft.savedAt).toLocaleString(pageLocale())})`;
    list.appendChild(item);
  }
  element("beta-closed-drafts").hidden = false;
  save.hidden = false;
  save.addEventListener("click", () => {
    save.disabled = true;
    draftsZip(drafts, Date.now())
      .then(
        (blob) => {
          download(blob, "p5stage-beta-drafts.zip");
          status.textContent = t.downloaded(drafts.length);
        },
        () => {
          status.textContent = t.downloadFailed;
        }
      )
      .finally(() => (save.disabled = false));
  });
}
