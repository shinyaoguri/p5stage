/**
 * スタジオ (#207 / #282 / #283) の画面の操作。作成・編集・見える範囲と参加の仕方・
 * 招待 URL の作り直しとコピー・参加。
 *
 * どれも同一オリジンの JSON API を叩くだけ (出どころの検査は API 側 — ADR 0008)。
 * 結果は画面の中の文で知らせる (`[data-form-status]`)。トーストにしないのは、
 * 失敗の理由 (「タイトルを入れてください」など) が直すまで要る**今の状態**だから。
 */

import {
  deadlineFromLocalValue,
  deadlineToLocalValue,
} from "../../lib/studios/deadline";
import { isWidening } from "../../lib/studios/access";
import { studioJoinPath } from "../../lib/studios/paths";
import {
  JOIN_POLICIES,
  STUDIO_VISIBILITIES,
  type JoinPolicy,
  type StudioVisibility,
} from "../../lib/studios/studio";
import { confirmTerms } from "../legal/terms-dialog";
import { readApiFailure, retryAfterTerms } from "../legal/terms-required";

/**
 * API の応答。失敗のときは利用者に見せる文言を `message` に入れて返す。
 *
 * 失敗の `code` は API のエラーの種類 (通信の失敗では null)。`termsVersion` は利用規約への
 * 同意が要ると断られたときの、同意を求めている版 (#290)。
 */
type ApiResult =
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly message: string;
      readonly code: string | null;
      readonly termsVersion: string | null;
    };

async function sendJson(
  url: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  payload?: unknown
): Promise<ApiResult> {
  let response: Response;
  try {
    response = await fetch(
      url,
      payload === undefined
        ? { method }
        : {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }
    );
  } catch {
    return {
      ok: false,
      message: "送れませんでした。接続を確かめてください",
      code: null,
      termsVersion: null,
    };
  }

  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (response.ok) return { ok: true, body };
  const { code, message, termsVersion } = readApiFailure(body);
  if (response.status === 401) {
    return {
      ok: false,
      message: "ログインが切れました。ログインし直してください",
      code,
      termsVersion,
    };
  }
  return {
    ok: false,
    message: message ?? `うまくいきませんでした (${response.status})`,
    code,
    termsVersion,
  };
}

/** 同意が要ると断られた結果なら、同意を求めている版。`retryAfterTerms` に渡す。 */
function termsVersionOf(result: ApiResult): string | null {
  return result.ok ? null : result.termsVersion;
}

/** フォームの中の状態の文。無ければ何も出さない (操作は壊さない)。 */
function setStatus(
  root: Element,
  message: string,
  kind: "error" | "info"
): void {
  const status = root.querySelector<HTMLElement>("[data-form-status]");
  if (status === null) return;
  status.textContent = message;
  status.dataset.kind = kind;
}

/** 送っている間はボタンを止める (二度押しでスタジオが 2 つできないように)。 */
async function whileBusy<T>(
  button: HTMLButtonElement | null,
  task: () => Promise<T>
): Promise<T> {
  if (button !== null) button.disabled = true;
  try {
    return await task();
  } finally {
    if (button !== null) button.disabled = false;
  }
}

function readStudioFields(form: HTMLFormElement): Record<string, string> {
  const data = new FormData(form);
  const field = (name: string): string => {
    const value = data.get(name);
    return typeof value === "string" ? value : "";
  };
  return {
    title: field("title"),
    description: field("description"),
  };
}

function submitButton(form: HTMLFormElement): HTMLButtonElement | null {
  return form.querySelector<HTMLButtonElement>("button[type='submit']");
}

/** スタジオを作り、できたスタジオのページへ移る (`/studios`)。 */
export function startCreateStudioForm(form: HTMLFormElement): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        "/api/studios",
        "POST",
        readStudioFields(form)
      );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      const next = result.body.next;
      if (typeof next === "string") location.assign(next);
    });
  });
}

/** スタジオの情報を書き換え、描き直す (`/studios/[id]` の主催向け)。 */
export function startEditStudioForm(
  form: HTMLFormElement,
  studioId: string
): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}`,
        "PATCH",
        readStudioFields(form)
      );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      location.reload();
    });
  });
}

/**
 * 見える範囲を広げる前の確認 (ADR 0043 の決定 6)。これから起きることと、起きないこと
 * (これまでの限定公開の作品は外に出ない) を両方言う。
 */
export const WIDENING_CONFIRM = [
  "見える範囲を「URL を知る人」に広げます。",
  "",
  "・これから出される作品は、URL を知る人なら誰でも (ログインしていなくても) 見られます",
  "・これまでに出された限定公開の作品は、外からは見えないままです (作者が出し直すと見えるようになります)",
  "・公開の作品と、主催・メンバーの人数は外から見えます",
].join("\n");

function readChoice<T extends string>(
  form: HTMLFormElement,
  name: string,
  values: readonly T[]
): T | null {
  const value = new FormData(form).get(name);
  return values.includes(value as T) ? (value as T) : null;
}

/**
 * 見える範囲と参加の仕方 (`/studios/[id]` の主催向け — ADR 0043 の決定 6・7)。
 *
 * 「誰でも参加できる」は「URL を知る人」のときだけ選べる (所属者だけのページは誰も
 * 「参加する」を押せない)。範囲を「所属者だけ」に戻したら、参加の仕方も招待 URL に戻す。
 * 広げる操作では、送る前に確かめる (`WIDENING_CONFIRM`)。
 */
export function startAccessForm(
  form: HTMLFormElement,
  studioId: string,
  current: StudioVisibility
): void {
  const openChoice = form.querySelector<HTMLInputElement>(
    "input[name='joinPolicy'][value='open']"
  );
  const inviteChoice = form.querySelector<HTMLInputElement>(
    "input[name='joinPolicy'][value='invite']"
  );
  const sync = (): void => {
    const visibility = readChoice(form, "visibility", STUDIO_VISIBILITIES);
    const canOpen = visibility === "unlisted";
    if (openChoice !== null) {
      openChoice.disabled = !canOpen;
      if (!canOpen && openChoice.checked && inviteChoice !== null) {
        inviteChoice.checked = true;
      }
    }
  };
  form.addEventListener("change", sync);
  sync();

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const visibility = readChoice(form, "visibility", STUDIO_VISIBILITIES);
    const joinPolicy: JoinPolicy =
      readChoice(form, "joinPolicy", JOIN_POLICIES) ?? "invite";
    if (visibility === null) return;
    if (isWidening(current, visibility) && !confirm(WIDENING_CONFIRM)) return;
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}`,
        "PATCH",
        { visibility, joinPolicy }
      );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      location.reload();
    });
  });
}

/** 招待 URL を作り直す前の確認。何が起きて、何が起きないかを両方言う。 */
export const REGENERATE_CONFIRM = [
  "招待 URL を作り直します。",
  "",
  "・今の URL はすぐに使えなくなります",
  "・参加済みのメンバーはそのまま残ります",
].join("\n");

/**
 * 招待 URL の欄 (`/studios/[id]` の主催向け)。コピーと作り直し。
 *
 * `root` の中に、URL を出す `input[data-invite-url]`・`[data-invite-copy]`・
 * `[data-invite-regenerate]`・`[data-form-status]` を置く。
 */
export function startInvitePanel(root: HTMLElement, studioId: string): void {
  const field = root.querySelector<HTMLInputElement>("input[data-invite-url]");
  const copy = root.querySelector<HTMLButtonElement>("[data-invite-copy]");
  const regenerate = root.querySelector<HTMLButtonElement>(
    "[data-invite-regenerate]"
  );
  if (field === null) return;

  copy?.addEventListener("click", () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(field.value);
        setStatus(root, "招待 URL をコピーしました", "info");
      } catch {
        // クリップボードを使えない環境では、選んでおいて手でコピーしてもらう。
        field.select();
        setStatus(root, "選んだ URL をコピーしてください", "info");
      }
    })();
  });

  regenerate?.addEventListener("click", () => {
    if (!confirm(REGENERATE_CONFIRM)) return;
    void whileBusy(regenerate, async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}`,
        "PATCH",
        { regenerateInvite: true }
      );
      if (!result.ok) {
        setStatus(root, result.message, "error");
        return;
      }
      const token = result.body.inviteToken;
      if (typeof token !== "string") return;
      field.value = new URL(
        studioJoinPath(studioId, token),
        location.origin
      ).href;
      setStatus(
        root,
        "招待 URL を作り直しました。前の URL はもう使えません",
        "info"
      );
    });
  });
}

/**
 * 「参加する」。参加できたらスタジオページへ移る (同じページなら描き直す)。
 *
 * 招待ページでは鍵を添え、誰でも参加できるスタジオのページ (ADR 0043 の決定 7) では
 * 鍵なしで送る。
 */
export function startJoinButton(
  button: HTMLButtonElement,
  studioId: string,
  inviteToken: string | null
): void {
  const root = button.closest("[data-join]") ?? document.body;
  button.addEventListener("click", () => {
    void whileBusy(button, async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}/join`,
        "POST",
        inviteToken === null ? {} : { token: inviteToken }
      );
      if (!result.ok) {
        setStatus(root, result.message, "error");
        return;
      }
      const next = result.body.next;
      if (typeof next === "string") location.assign(next);
    });
  });
}

// --- コレクションと作品を出すこと ---------------------------------------------

function collectionsUrl(studioId: string): string {
  return `/api/studios/${encodeURIComponent(studioId)}/collections`;
}

function collectionUrl(studioId: string, collectionId: string): string {
  return `${collectionsUrl(studioId)}/${encodeURIComponent(collectionId)}`;
}

function entriesUrl(studioId: string, collectionId: string): string {
  return `${collectionUrl(studioId, collectionId)}/entries`;
}

/**
 * コレクションの作成・編集のフォーム (`CollectionForm.astro`)。
 * `data-collection-id` があれば編集、無ければ作成。
 *
 * 締切は**このブラウザの時刻帯で**読み書きする。サーバへはミリ秒で送る
 * (`lib/studios/deadline.ts`)。
 */
export function startCollectionForm(
  form: HTMLFormElement,
  studioId: string
): void {
  const deadline = form.querySelector<HTMLInputElement>(
    "input[name='deadline']"
  );
  const initial = deadline?.dataset.deadline;
  if (deadline && initial !== undefined && initial !== "") {
    deadline.value = deadlineToLocalValue(Number(initial));
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const text = (name: string): string => {
      const value = data.get(name);
      return typeof value === "string" ? value : "";
    };
    const deadlineAt = deadlineFromLocalValue(text("deadline"));
    if (deadlineAt === undefined) {
      setStatus(form, "締切の日時が読めません", "error");
      return;
    }
    const payload = {
      title: text("title"),
      description: text("description"),
      deadlineAt,
      draft: data.get("draft") !== null,
    };
    const collectionId = form.dataset.collectionId;

    void whileBusy(submitButton(form), async () => {
      const result =
        collectionId === undefined
          ? await sendJson(collectionsUrl(studioId), "POST", payload)
          : await sendJson(
              collectionUrl(studioId, collectionId),
              "PATCH",
              payload
            );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      location.reload();
    });
  });
}

/** コレクションを消す前の確認。何が消え、何が残るかを両方言う。 */
export const DELETE_COLLECTION_CONFIRM = [
  "このコレクションを削除します。",
  "",
  "・中に出された作品の記録 (出した日時・版) も消えます",
  "・作品そのものは、それぞれの作者の手元に残ります",
].join("\n");

/** 並びの中でのコレクションの ID。ページに描かれた順。 */
function collectionOrder(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-collection]"),
  ].flatMap((item) => {
    const id = item.dataset.collectionId;
    return id === undefined ? [] : [id];
  });
}

/**
 * コレクションの「上へ / 下へ / 削除」(主催向け)。`root` はコレクション 1 つの操作欄で、
 * 祖先の `[data-collection]` がどのコレクションかを持つ。
 */
export function startCollectionControls(
  root: HTMLElement,
  studioId: string
): void {
  const collectionId =
    root.closest<HTMLElement>("[data-collection]")?.dataset.collectionId;
  if (collectionId === undefined) return;

  for (const button of root.querySelectorAll<HTMLButtonElement>(
    "[data-move]"
  )) {
    button.addEventListener("click", () => {
      const order = collectionOrder();
      const from = order.indexOf(collectionId);
      const to = button.dataset.move === "up" ? from - 1 : from + 1;
      if (from < 0 || to < 0 || to >= order.length) return;
      [order[from], order[to]] = [order[to] ?? "", order[from] ?? ""];

      void whileBusy(button, async () => {
        const result = await sendJson(collectionsUrl(studioId), "PUT", {
          order,
        });
        if (!result.ok) {
          setStatus(root, result.message, "error");
          return;
        }
        location.reload();
      });
    });
  }

  const remove = root.querySelector<HTMLButtonElement>(
    "[data-delete-collection]"
  );
  remove?.addEventListener("click", () => {
    if (!confirm(DELETE_COLLECTION_CONFIRM)) return;
    void whileBusy(remove, async () => {
      const result = await sendJson(
        collectionUrl(studioId, collectionId),
        "DELETE"
      );
      if (!result.ok) {
        setStatus(root, result.message, "error");
        return;
      }
      location.reload();
    });
  });
}

/**
 * 作品を出すフォーム。メンバーは自分の作品を選ぶ。主催は自分の作品を選ぶか、
 * 誰かの作品の URL を貼る (貼った方を優先する)。
 */
export function startEntryForm(form: HTMLFormElement, studioId: string): void {
  const collectionId = form.dataset.collectionId;
  if (collectionId === undefined) return;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const pasted = data.get("reference");
    const chosen = data.get("sketch");
    const sketch =
      typeof pasted === "string" && pasted.trim() !== ""
        ? pasted.trim()
        : typeof chosen === "string"
          ? chosen
          : "";
    if (sketch === "") {
      setStatus(form, "出す作品を選ぶか、作品の URL を入れてください", "error");
      return;
    }

    void whileBusy(submitButton(form), async () => {
      // 作品を外へ出す操作なので、利用規約への同意が要ると断られうる (#290)。
      // 同意してもらえたら同じ操作を一度だけやり直す。
      const result = await retryAfterTerms(
        () => sendJson(entriesUrl(studioId, collectionId), "POST", { sketch }),
        termsVersionOf,
        confirmTerms
      );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      location.reload();
    });
  });
}

/** 出した作品を外すボタン (`[data-withdraw]`)。`root` の中の全てを受け持つ。 */
export function startWithdrawButtons(
  root: HTMLElement,
  studioId: string
): void {
  root.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
      "button[data-withdraw]"
    );
    if (!button) return;
    const { collectionId, sketchId } = button.dataset;
    if (collectionId === undefined || sketchId === undefined) return;
    if (
      !confirm("この作品をコレクションから外します。作品そのものは消えません。")
    ) {
      return;
    }

    void whileBusy(button, async () => {
      const result = await sendJson(
        `${entriesUrl(studioId, collectionId)}/${encodeURIComponent(sketchId)}`,
        "DELETE"
      );
      if (!result.ok) {
        alert(result.message);
        return;
      }
      location.reload();
    });
  });
}
