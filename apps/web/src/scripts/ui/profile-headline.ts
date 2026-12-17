/**
 * プロフィールの見出しの作品 (#493 / ADR 0073 決定 4) の、再生と選び直し。
 *
 * - 帯の動くサムネイルは一覧のカードと同じ作法で再生する (`card-motion.ts`): 画面に出ている
 *   間だけ、**動きを減らす設定では止めたまま**。JS が無ければ静止画 (poster) のまま
 * - 「見出しの作品を選ぶ」は本人にだけ出す (`profile-own-tabs.ts` が出す)。押すと候補を引いて
 *   ダイアログを開き、保存したら API の応答 (`HeadlineView`) で帯をその場で差し替える。
 *   ページは共有キャッシュに載るので、読み直しても最大 60 秒は前の帯が返る — その場で
 *   差し替えないと、本人には保存が効かなかったように見える
 *
 * 選べるかどうかは API (`/api/users/me/headline`) が本人と作品の状態で守っている。
 * ここで決まるのは見せ方だけ。
 */

import "../../styles/dialog.css";

import type { HeadlineCandidate, HeadlineView } from "../../lib/users/headline";

import { startCardMotion } from "./card-motion";
import { frameDialog } from "./dialog-frame";
import { showToast } from "./toast";

/** 帯を入れる枠 (ProfileFrame.astro)。中身は帯か空。 */
export const HEADLINE_SLOT_SELECTOR = "[data-profile-headline]";
/** 帯の動くサムネイル。 */
export const HEADLINE_MOTION_SELECTOR = "video[data-headline-motion]";
/** 本人にだけ出す「見出しの作品を選ぶ」。 */
const EDIT_SELECTOR = "[data-headline-edit]";

const ENDPOINT = "/api/users/me/headline";

/** 選んだ作品がいま出せないときの但し書き (見本帳 #949 と同じ文言)。 */
const UNAVAILABLE_NOTICE =
  "選んだ作品はいま公開されていないので、ふつうの見出しを出しています。公開に戻ると、また出ます。";

const FAILED = "うまくいきませんでした。時間をおいてもう一度試してください。";

interface ChoiceResponse {
  readonly sketchId: string | null;
  readonly shown: boolean;
  readonly candidates: readonly HeadlineCandidate[];
}

/** 帯を描く。`view` が null なら枠を空にする (ふつうの見出し)。 */
export function renderHeadline(
  slot: HTMLElement,
  view: HeadlineView | null
): void {
  slot.replaceChildren();
  // 空の枠をグリッドの行に残さない (行の間の余白が空いて見える)。
  slot.hidden = view === null;
  if (view === null) return;

  const link = document.createElement("a");
  link.className = "headline";
  link.href = view.href;

  // 題が名前を持つので、絵は飾り。
  let picture: HTMLElement;
  if (view.motionUrl !== null) {
    const video = document.createElement("video");
    video.src = view.motionUrl;
    video.poster = view.stillUrl;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.preload = "none";
    video.setAttribute("aria-hidden", "true");
    video.tabIndex = -1;
    video.dataset.headlineMotion = "";
    picture = video;
  } else {
    const image = document.createElement("img");
    image.src = view.stillUrl;
    image.alt = "";
    picture = image;
  }
  picture.className = "headline-picture";

  const caption = document.createElement("span");
  caption.className = "headline-caption";
  const title = document.createElement("span");
  title.className = "headline-title";
  title.textContent = view.title;
  const go = document.createElement("span");
  go.className = "headline-go";
  go.textContent = "作品を見る";
  caption.appendChild(title);
  caption.appendChild(go);

  link.appendChild(picture);
  link.appendChild(caption);
  slot.appendChild(link);
}

/** 応答の本文を、帯の値として読む。形が違えば undefined。 */
function readHeadlineView(value: unknown): HeadlineView | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  if (
    typeof source.title !== "string" ||
    typeof source.href !== "string" ||
    typeof source.stillUrl !== "string" ||
    !(source.motionUrl === null || typeof source.motionUrl === "string")
  ) {
    return undefined;
  }
  return {
    title: source.title,
    href: source.href,
    stillUrl: source.stillUrl,
    motionUrl: source.motionUrl,
  };
}

async function fetchChoice(): Promise<ChoiceResponse | null> {
  try {
    const response = await fetch(ENDPOINT, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    return (await response.json()) as ChoiceResponse;
  } catch {
    return null;
  }
}

/** 選び直しを送る。成功なら新しい帯の値、失敗なら見せる文言。 */
async function sendChoice(
  sketchId: string | null
): Promise<{ view: HeadlineView | null } | { message: string }> {
  try {
    const response = await fetch(ENDPOINT, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sketchId }),
    });
    const body = (await response.json().catch(() => null)) as {
      headline?: unknown;
      message?: unknown;
    } | null;
    if (!response.ok) {
      return {
        message:
          response.status === 404
            ? "この作品は選べなくなりました。読み直してから選び直してください。"
            : typeof body?.message === "string"
              ? body.message
              : FAILED,
      };
    }
    const view = readHeadlineView(body?.headline ?? null);
    return view === undefined ? { message: FAILED } : { view };
  } catch {
    return { message: FAILED };
  }
}

/** 選ぶダイアログ。開くたびに候補を引き直して組み立て、閉じたら DOM から外す。 */
function openDialog(choice: ChoiceResponse, slot: HTMLElement): void {
  const dialog = document.createElement("dialog");
  dialog.className = "app-dialog";
  dialog.dataset.headlineDialog = "";
  dialog.setAttribute("aria-labelledby", "headline-dialog-heading");

  const heading = document.createElement("h2");
  heading.id = "headline-dialog-heading";
  heading.textContent = "見出しの作品を選ぶ";

  const note = document.createElement("p");
  note.className = "app-note";
  note.textContent =
    "選んだ作品の動くサムネイルを、プロフィールの名前の上に出します。押すと作品のページへ移ります。";

  const field = document.createElement("label");
  field.className = "app-field app-field-separated";
  field.textContent = "見出しに置く作品";
  const select = document.createElement("select");
  select.className = "field";
  select.name = "headline";
  const none = document.createElement("option");
  none.value = "";
  none.textContent = "置かない";
  select.appendChild(none);
  // 選んだまま出せなくなった作品は候補に無い。選択を残したまま閉じられるよう、印だけ並べる。
  const keptUnavailable = choice.sketchId !== null && !choice.shown;
  if (keptUnavailable) {
    const kept = document.createElement("option");
    kept.value = choice.sketchId ?? "";
    kept.textContent = "いま公開されていない作品 (選んだまま)";
    select.appendChild(kept);
  }
  for (const candidate of choice.candidates) {
    const option = document.createElement("option");
    option.value = candidate.id;
    option.textContent = candidate.title;
    select.appendChild(option);
  }
  select.value = choice.sketchId ?? "";
  field.appendChild(select);

  const hint = document.createElement("span");
  hint.className = "app-field-hint";
  hint.textContent = keptUnavailable
    ? UNAVAILABLE_NOTICE
    : choice.candidates.length === 0
      ? "公開中の作品がまだありません。作品を公開すると選べます。"
      : "";
  hint.dataset.headlineNotice = "";
  field.appendChild(hint);

  const error = document.createElement("p");
  error.className = "app-dialog-error";
  error.setAttribute("role", "alert");

  const actions = document.createElement("div");
  actions.className = "app-dialog-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "button";
  cancel.textContent = "やめる";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "button button-primary app-dialog-proceed";
  save.textContent = "保存";
  actions.appendChild(cancel);
  actions.appendChild(save);

  dialog.appendChild(heading);
  dialog.appendChild(note);
  dialog.appendChild(field);
  dialog.appendChild(error);
  dialog.appendChild(actions);

  let busy = false;
  const setBusy = (next: boolean): void => {
    busy = next;
    cancel.disabled = next;
    save.disabled = next;
    select.disabled = next;
    dialog.toggleAttribute("aria-busy", next);
  };

  cancel.addEventListener("click", () => {
    if (!busy) dialog.close();
  });
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  save.addEventListener("click", () => {
    const sketchId = select.value === "" ? null : select.value;
    // 変えていなければ送らない (出せない作品を選んだままにしたときも、ここで閉じる)。
    if (sketchId === choice.sketchId) {
      dialog.close();
      return;
    }
    error.textContent = "";
    setBusy(true);
    void sendChoice(sketchId).then((result) => {
      setBusy(false);
      if ("message" in result) {
        error.textContent = result.message;
        return;
      }
      renderHeadline(slot, result.view);
      dialog.close();
      showToast(
        sketchId === null
          ? "見出しの作品を外しました"
          : "見出しの作品を保存しました",
        "success"
      );
    });
  });

  document.body.appendChild(dialog);
  const release = frameDialog(dialog);
  dialog.addEventListener("close", () => {
    release();
    dialog.remove();
  });
  dialog.showModal();
  select.focus();
}

/** 帯の再生を始め、本人向けの「見出しの作品を選ぶ」を繋ぐ。 */
export function startProfileHeadline(root: Document): void {
  startCardMotion(root, HEADLINE_MOTION_SELECTOR);

  const slot = root.querySelector<HTMLElement>(HEADLINE_SLOT_SELECTOR);
  const edit = root.querySelector<HTMLButtonElement>(EDIT_SELECTOR);
  if (slot === null || edit === null) return;

  edit.addEventListener("click", () => {
    if (edit.disabled) return;
    edit.disabled = true;
    void fetchChoice().then((choice) => {
      edit.disabled = false;
      if (choice === null) {
        showToast(FAILED, "error");
        return;
      }
      openDialog(choice, slot);
    });
  });
}
