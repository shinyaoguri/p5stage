/**
 * コレクションの中の作品の並び (#1417)・見せる秒数 (#1435)・Cast で映す作品 (#1112) の
 * ダイアログ。変えたら自動で保存する (#1486 / ADR 1461)。
 *
 * 変えたまとまりだけを送る。長さだけを変えて、並べ替えたことにしない。
 */

import { collectionMessages } from "../../lib/i18n/collection";
import { IDLE_MS, type Collected } from "../autosave/auto-saver";
import { startAutoSaveDialog } from "../autosave/autosave-dialog";
import { setFieldError } from "../autosave/field-error";
import { saveRequest } from "../autosave/save-request";
import { startAutoSave } from "../autosave/save-state";
import { pageLocale } from "../ui/page-locale";

import { VALUE_IDLE_MS } from "./collection-edit";
import { readOrder, refreshMoveButtons, startRowMoves } from "./studio-forms";

const t = collectionMessages(pageLocale());

/** Cast で映す作品の欄。Cast で開けるコレクションだけが持つ。 */
function programChooser(root: HTMLElement) {
  const choose = root.querySelector<HTMLInputElement>("[data-program-choose]");
  const all = root.querySelector<HTMLButtonElement>("[data-program-all]");
  const count = root.querySelector("[data-program-count]");
  if (choose === null || all === null || count === null) return null;
  const works = [
    ...root.querySelectorAll<HTMLInputElement>("input[data-in-program]"),
  ];
  const chosen = () => works.filter(({ checked }) => checked);
  return {
    all,
    /** 送る値。選ばないなら null (全部)。 */
    value: () =>
      choose.checked
        ? chosen().map(({ dataset }) => dataset.inProgram ?? "")
        : null,
    toggleAll(): void {
      const checked = chosen().length === 0;
      for (const work of works) work.checked = checked;
    },
    refresh(): void {
      for (const part of [
        ...root.querySelectorAll<HTMLElement>("[data-program-tools]"),
        ...works,
      ])
        part.hidden = !choose.checked;
      count.textContent = `${chosen().length} / ${works.length}`;
      all.textContent =
        (chosen().length === 0
          ? all.dataset.programAll
          : all.dataset.programNone) ?? "";
    },
  };
}

export function startEntryOrder(dialog: HTMLDialogElement, url: string): void {
  const root = dialog.querySelector<HTMLElement>("[data-save-state-root]");
  const list = dialog.querySelector<HTMLElement>("[data-order-list]");
  if (!root || !list) return;
  const lengths = [
    ...list.querySelectorAll<HTMLInputElement>("input[data-play-seconds]"),
  ];
  const program = programChooser(dialog);

  const read = () => ({
    order: readOrder(list),
    seconds: new Map(
      lengths.map(({ dataset, value }) => [dataset.playSeconds ?? "", value])
    ),
    program: program?.value() ?? null,
  });
  let saved = read();
  /** 「元の並びに戻す」を押した。次に送るまで残す。 */
  let resetting = false;

  const collect = (): Collected => {
    let invalid = false;
    for (const field of lengths) {
      const bad = !field.validity.valid;
      setFieldError(field, bad ? t.badNumber(field.min, field.max) : null);
      invalid ||= bad;
    }
    if (invalid) return { kind: "invalid" };

    const now = read();
    const moved = now.order.join(" ") !== saved.order.join(" ");
    const seconds = [...now.seconds].filter(
      ([id, value]) => value !== saved.seconds.get(id)
    );
    const chosen =
      JSON.stringify(now.program) !== JSON.stringify(saved.program);
    if (!resetting && !moved && seconds.length === 0 && !chosen) {
      return { kind: "clean" };
    }
    const payload = {
      ...(resetting ? { order: [] } : moved ? { order: now.order } : {}),
      ...(seconds.length === 0
        ? {}
        : {
            seconds: Object.fromEntries(
              seconds.map(([id, value]) => [
                id,
                value === "" ? null : Number(value),
              ])
            ),
          }),
      ...(chosen ? { program: now.program } : {}),
    };
    return {
      kind: "ready",
      send: () => saveRequest(url, "PUT", payload),
      settled: () => {
        saved = now;
        resetting = false;
      },
    };
  };
  const saver = startAutoSave(root, collect);

  // 何段も動かす・いくつも選ぶときは続けて押すので、手が止まってからまとめて送る。
  startRowMoves(list, () => saver.touch());
  dialog.addEventListener("input", ({ target }) => {
    const length = lengths.some((field) => field === target);
    if (!length) program?.refresh();
    saver.touch(length ? VALUE_IDLE_MS : IDLE_MS);
  });
  list.addEventListener("focusout", ({ target }) => {
    if (lengths.some((field) => field === target)) saver.commit();
  });
  program?.all.addEventListener("click", () => {
    program.toggleAll();
    program.refresh();
    saver.touch();
  });
  const reset = dialog.querySelector<HTMLButtonElement>("[data-order-reset]");
  reset?.addEventListener("click", () => {
    void (async () => {
      resetting = true;
      saver.commit();
      await saver.flush();
      // 元の並びはサーバーが知っている。送れたら読み直して見せる。
      if (saver.state.status === "saved") location.reload();
    })();
  });

  startAutoSaveDialog(dialog, saver, {
    closed: (changed) => {
      if (changed) location.reload();
    },
  });
  refreshMoveButtons(list);
  program?.refresh();
}
