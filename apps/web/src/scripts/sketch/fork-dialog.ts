/** 派生を作る前に、作品名と公開範囲を決める (#975)。 */

import { sketchMessages } from "../../lib/i18n/sketch";
import "../../styles/dialog.css";
import { sketchPath } from "../../lib/sketches/content";
import type { ForkInput } from "../../lib/sketches/fork";
import { LICENSE_SHORT_NAME, LICENSE_URL } from "../../lib/sketches/license";
import { TITLE_MAX_LENGTH, type Visibility } from "../../lib/sketches/sketch";
import { visibilityLabel } from "../../lib/sketches/sketch-about";
import { ICONS } from "../../lib/ui/icons";
import { pageLocale, pagePath } from "../ui/page-locale";
import { frameDialog } from "../ui/dialog-frame";
import type { ForkError } from "./fork-sketch";

const t = sketchMessages(pageLocale());

interface ForkSourceSketch {
  readonly sketchId: string;
  readonly ownerLogin: string;
  readonly title: string;
  readonly visibility: Visibility;
}

/** 参照先を見ても入力中の画面を失わないようにする。 */
function linkTo(text: string, href: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = text;
  const icon = document.createElement("span");
  icon.innerHTML = ICONS.externalLink;
  link.appendChild(icon);
  return link;
}

function visibilityChoice(
  group: HTMLFieldSetElement,
  value: Visibility
): HTMLInputElement {
  const label = document.createElement("label");
  const radio = document.createElement("input");
  radio.type = "radio";
  radio.name = "visibility";
  radio.value = value;
  label.appendChild(radio);
  label.appendChild(
    document.createTextNode(visibilityLabel(value, pageLocale()))
  );
  group.appendChild(label);
  return radio;
}

/** 派生元が限定公開なら、公開を選んだときにその点を知らせる。 */
function visibilityField(sourceVisibility: Visibility) {
  const group = document.createElement("fieldset");
  group.className = "fork-visibility";
  const legend = document.createElement("legend");
  legend.textContent = t.visibility;
  group.appendChild(legend);
  const listed = visibilityChoice(group, "public");
  const unlisted = visibilityChoice(group, "unlisted");
  listed.checked = sourceVisibility === "public";
  unlisted.checked = !listed.checked;

  const hint = document.createElement("p");
  hint.id = "fork-unlisted-note";
  hint.className = "app-note";
  hint.textContent = t.forkUnlistedNote;
  unlisted.setAttribute("aria-describedby", hint.id);
  group.appendChild(hint);

  const warning = document.createElement("p");
  warning.className = "fork-warning";
  warning.id = "fork-warning";
  listed.setAttribute("aria-describedby", warning.id);
  warning.setAttribute("aria-live", "polite");
  function updateWarning(): void {
    warning.textContent =
      sourceVisibility === "unlisted" && listed.checked ? t.forkWarning : "";
  }
  group.addEventListener("change", updateWarning);
  group.appendChild(warning);

  return {
    group,
    selection: () =>
      ({
        visibility: listed.checked ? "public" : "unlisted",
        sourceVisibility,
      }) as const,
    // 作成時に初めて派生元が限定公開だと分かったときは改めて選んでもらう。
    resetToUnlisted() {
      sourceVisibility = "unlisted";
      unlisted.checked = true;
      updateWarning();
    },
  };
}

/** 閉じたら破棄し、次に開くときはその時点の派生元の値から始める。 */
export function showForkDialog(
  source: ForkSourceSketch,
  run: (input: ForkInput) => Promise<ForkError | null>
): void {
  const dialog = document.createElement("dialog");
  dialog.className = "app-dialog fork-dialog";
  dialog.id = "fork-dialog";
  const heading = document.createElement("h2");
  heading.id = "fork-heading";
  heading.textContent = t.forkHeading;
  dialog.setAttribute("aria-labelledby", heading.id);
  // 最初のリンクに飛ばず、スマホのキーボードも開かずに全体を見渡せる。
  heading.tabIndex = -1;
  heading.autofocus = true;
  dialog.appendChild(heading);

  const origin = document.createElement("p");
  origin.className = "fork-source";
  origin.textContent = t.forkFrom;
  origin.appendChild(
    linkTo(
      `@${source.ownerLogin} / ${source.title}`,
      pagePath(sketchPath(source.ownerLogin, source.sketchId))
    )
  );
  dialog.appendChild(origin);

  const form = document.createElement("form");
  const name = document.createElement("label");
  name.className = "app-field";
  name.textContent = t.forkName;
  const title = document.createElement("input");
  title.className = "field";
  title.name = "title";
  title.maxLength = TITLE_MAX_LENGTH;
  title.value = source.title;
  title.autocomplete = "off";
  name.appendChild(title);
  form.appendChild(name);

  const scope = visibilityField(source.visibility);
  form.appendChild(scope.group);

  const note = document.createElement("p");
  note.className = "app-note";
  note.textContent = t.forkGist;
  form.appendChild(note);
  const license = document.createElement("p");
  license.className = "app-note";
  license.id = "fork-license-note";
  license.textContent = t.forkLicense;
  license.appendChild(linkTo(LICENSE_SHORT_NAME, LICENSE_URL));
  form.appendChild(license);

  const error = document.createElement("p");
  error.className = "app-dialog-error";
  error.setAttribute("role", "alert");
  error.id = "fork-error";
  form.appendChild(error);
  form.addEventListener("input", () => {
    error.textContent = "";
  });

  const actions = document.createElement("div");
  actions.className = "app-dialog-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "button";
  cancel.textContent = t.cancel;
  cancel.addEventListener("click", () => dialog.close());
  actions.appendChild(cancel);
  const proceed = document.createElement("button");
  proceed.type = "submit";
  proceed.id = "fork-confirm";
  proceed.className = "button button-primary app-dialog-proceed";
  proceed.textContent = t.forkCreate;
  actions.appendChild(proceed);
  form.appendChild(actions);
  dialog.appendChild(form);

  // 派生は送った数だけ作品を作る。送信中の二度押し・入力変更・取り消しを防ぐ。
  function setBusy(busy: boolean): void {
    title.disabled = busy;
    scope.group.disabled = busy;
    cancel.disabled = busy;
    proceed.disabled = busy;
    proceed.textContent = busy ? t.forkCreating : t.forkCreate;
  }
  dialog.addEventListener("cancel", (event) => {
    if (proceed.disabled) event.preventDefault();
  });
  async function submit(): Promise<void> {
    if (proceed.disabled) return;
    if (title.value.trim() === "") {
      error.textContent = t.forkNameRequired;
      title.focus();
      return;
    }
    error.textContent = "";
    setBusy(true);
    try {
      const failure = await run({
        title: title.value,
        ...scope.selection(),
      });
      if (failure === null) {
        dialog.close();
        return;
      }
      if (failure.code === "source_unlisted") {
        scope.resetToUnlisted();
      }
      error.textContent = failure.message;
    } finally {
      setBusy(false);
    }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit();
  });

  document.body.appendChild(dialog);
  const release = frameDialog(dialog);
  dialog.addEventListener(
    "close",
    () => {
      release();
      dialog.remove();
    },
    { once: true }
  );
  dialog.showModal();
}
