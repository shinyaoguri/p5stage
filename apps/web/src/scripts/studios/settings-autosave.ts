/**
 * スタジオの画面のうち、変えたら自動で保存する欄 (#1463 / ADR 1461)。スタジオの情報・見える
 * 範囲と参加の仕方・コレクションの並び・自分の名前。
 *
 * ページは読み直さない。ほかの欄に書きかけがあるかもしれないので、保存した値に合わせて
 * 変わる所だけを直す。
 */

import { autosaveMessages } from "../../lib/i18n/autosave";
import {
  JOIN_POLICIES,
  STUDIO_VISIBILITIES,
  type JoinPolicy,
  type StudioVisibility,
} from "../../lib/studios/studio";
import { memberLabel } from "../../lib/studios/access";
import type { Collected } from "../autosave/auto-saver";
import { setFieldError } from "../autosave/field-error";
import { saveRequest } from "../autosave/save-request";
import { startAutoSave } from "../autosave/save-state";
import { askConfirm } from "../ui/confirm-dialog";
import { pageLocale } from "../ui/page-locale";

import {
  collectionsUrl,
  readOrder,
  refreshMoveButtons,
  startRowMoves,
  wideningConfirm,
} from "./studio-forms";

const t = autosaveMessages(pageLocale());

function studioUrl(studioId: string): string {
  return `/api/studios/${encodeURIComponent(studioId)}`;
}

/** 欄のまとまりの中の、状態を出す所。 */
function stateRoot(panel: HTMLElement): HTMLElement | null {
  return panel.querySelector<HTMLElement>("[data-save-state-root]");
}

/** タイトル・説明・名前の入力例。`onTitle` は、タイトルを保存できたときに呼ぶ。 */
export function startStudioInfo(
  panel: HTMLElement,
  studioId: string,
  onTitle: (title: string) => void
): void {
  const root = stateRoot(panel);
  const form = panel.querySelector("form");
  const title = panel.querySelector<HTMLInputElement>("[name='title']");
  const description = panel.querySelector<HTMLTextAreaElement>(
    "[name='description']"
  );
  const nameHint = panel.querySelector<HTMLInputElement>("[name='nameHint']");
  if (!root || !form || !title || !description || !nameHint) return;

  const read = () => ({
    title: title.value,
    description: description.value,
    nameHint: nameHint.value,
  });
  let saved = read();

  const collect = (): Collected => {
    const now = read();
    const blank = now.title.trim() === "";
    setFieldError(title, blank ? t.blank : null);
    const info =
      now.title !== saved.title || now.description !== saved.description;
    const hint = now.nameHint !== saved.nameHint;
    if (!info && !hint) return { kind: "clean" };
    if (blank) return { kind: "invalid" };
    // 変えたまとまりだけを送る。ほかの主催が直した欄を、古い値で戻さない。
    const payload = {
      ...(info ? { title: now.title, description: now.description } : {}),
      ...(hint ? { nameHint: now.nameHint } : {}),
    };
    return {
      kind: "ready",
      send: () => saveRequest(studioUrl(studioId), "PATCH", payload),
      settled: () => {
        if (now.title !== saved.title) onTitle(now.title.trim());
        saved = now;
      },
    };
  };

  const saver = startAutoSave(root, collect);
  form.addEventListener("input", () => {
    if (title.value.trim() !== "") setFieldError(title, null);
    saver.touch();
  });
  form.addEventListener("change", () => saver.commit());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saver.commit();
  });
}

interface Access {
  readonly visibility: StudioVisibility;
  readonly joinPolicy: JoinPolicy;
}

/**
 * 見える範囲と参加の仕方 (ADR 0043 の決定 6・7)。選んだらすぐ送る。
 *
 * 「誰でも参加できる」は「URL を知る人」か「公開」のときだけ選べる (所属者だけのページは誰も
 * 「参加する」を押せない)。範囲を「所属者だけ」に戻したら、参加の仕方も招待 URL に戻す。
 * 広げるときは送る前に確かめ、やめたら選択も元へ戻す。
 */
export function startAccessPanel(panel: HTMLElement, studioId: string): void {
  const root = stateRoot(panel);
  const form = panel.querySelector("form");
  const open = panel.querySelector<HTMLInputElement>(
    "input[name='joinPolicy'][value='open']"
  );
  const note = panel.querySelector<HTMLElement>("[data-widening-note]");
  if (!root || !form || !open) return;

  const read = (): Access => {
    const data = new FormData(form);
    return {
      // 読めない値は所属者だけと読む (広げる確かめを出す側に倒す)。
      visibility:
        STUDIO_VISIBILITIES.find((one) => one === data.get("visibility")) ??
        "members",
      joinPolicy:
        JOIN_POLICIES.find((one) => one === data.get("joinPolicy")) ?? "invite",
    };
  };
  const show = ({ visibility, joinPolicy }: Access): void => {
    for (const input of form.querySelectorAll<HTMLInputElement>("input")) {
      input.checked =
        input.value === (input.name === "visibility" ? visibility : joinPolicy);
    }
    open.disabled = visibility === "members";
  };
  const same = (a: Access, b: Access): boolean =>
    a.visibility === b.visibility && a.joinPolicy === b.joinPolicy;

  let saved = read();
  /** 送ってよいと決まった選択。広げる確かめの答えを待つ間は、画面の選択と違う。 */
  let wanted = saved;

  const collect = (): Collected => {
    const now = wanted;
    if (same(now, saved)) return { kind: "clean" };
    return {
      kind: "ready",
      send: () => saveRequest(studioUrl(studioId), "PATCH", now),
      settled: () => {
        saved = now;
        form.dataset.currentVisibility = now.visibility;
        if (note !== null) note.hidden = now.visibility !== "members";
      },
    };
  };
  const saver = startAutoSave(root, collect);

  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("change", () => {
    void (async () => {
      const chosen = read();
      const next: Access =
        chosen.visibility === "members"
          ? { visibility: "members", joinPolicy: "invite" }
          : chosen;
      const confirm = wideningConfirm(wanted.visibility, next.visibility);
      if (confirm !== null && !(await askConfirm(confirm))) {
        show(wanted);
        return;
      }
      wanted = next;
      show(wanted);
      saver.commit();
    })();
  });
}

/** コレクションの並び (#397 / ADR 0086)。動かすたびに送る。 */
export function startCollectionOrder(
  panel: HTMLElement,
  studioId: string
): void {
  const root = stateRoot(panel);
  const list = panel.querySelector<HTMLElement>("[data-order-list]");
  if (!root || !list) return;

  let saved = readOrder(list).join(" ");
  const saver = startAutoSave(root, () => {
    const order = readOrder(list);
    const now = order.join(" ");
    if (now === saved) return { kind: "clean" };
    return {
      kind: "ready",
      send: () => saveRequest(collectionsUrl(studioId), "PUT", { order }),
      settled: () => {
        saved = now;
      },
    };
  });
  // 何段も動かすときは続けて押すので、手が止まってからまとめて送る。
  startRowMoves(list, () => saver.touch());
  refreshMoveButtons(list);
}

/**
 * スタジオの中だけの名前 (#538 / ADR 0082)。空にすると名乗らない。
 *
 * 保存できたら、名簿の自分の行にもその場で映す。
 */
export function startMemberName(
  panel: HTMLElement,
  studioId: string,
  login: string
): void {
  const root = stateRoot(panel);
  const form = panel.querySelector("form");
  const field = panel.querySelector<HTMLInputElement>("[name='memberName']");
  if (!root || !form || !field) return;

  let saved = field.value;
  const saver = startAutoSave(root, () => {
    const name = field.value;
    if (name === saved) return { kind: "clean" };
    return {
      kind: "ready",
      send: () => saveRequest(`${studioUrl(studioId)}/name`, "PUT", { name }),
      settled: () => {
        saved = name;
        showMemberName(login, name.trim());
      },
    };
  });
  field.addEventListener("input", () => saver.touch());
  field.addEventListener("change", () => saver.commit());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saver.commit();
  });
}

/** 名簿 (`StudioRosterList.astro`) の `login` の行に、名前を映す。 */
function showMemberName(login: string, name: string): void {
  for (const row of document.querySelectorAll<HTMLElement>(
    "[data-roster-row]"
  )) {
    if (row.dataset.rosterRow !== login) continue;
    const label = row.querySelector<HTMLElement>("[data-roster-name]");
    if (label !== null) {
      label.textContent = name;
      label.hidden = name === "";
    }
    const link = row.querySelector("a");
    if (link !== null) link.title = memberLabel(login, name || null);
  }
}
