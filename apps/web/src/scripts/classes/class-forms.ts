/**
 * クラス (#207) の画面の操作。作成・編集・招待 URL の作り直しとコピー・参加。
 *
 * どれも同一オリジンの JSON API を叩くだけ (出どころの検査は API 側 — ADR 0008)。
 * 結果は画面の中の文で知らせる (`[data-form-status]`)。トーストにしないのは、
 * 失敗の理由 (「タイトルを入れてください」など) が直すまで要る**今の状態**だから。
 */

import { classJoinPath } from "../../lib/classes/paths";

/** API の応答。失敗のときは利用者に見せる文言を `message` に入れて返す。 */
type ApiResult =
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | { readonly ok: false; readonly message: string };

async function sendJson(
  url: string,
  method: "POST" | "PATCH",
  payload: unknown
): Promise<ApiResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, message: "送れませんでした。接続を確かめてください" };
  }

  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (response.ok) return { ok: true, body };
  if (response.status === 401) {
    return {
      ok: false,
      message: "ログインが切れました。ログインし直してください",
    };
  }
  return {
    ok: false,
    message:
      typeof body.message === "string" && body.message !== ""
        ? body.message
        : `うまくいきませんでした (${response.status})`,
  };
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

/** 送っている間はボタンを止める (二度押しでクラスが 2 つできないように)。 */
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

function readClassFields(form: HTMLFormElement): Record<string, string> {
  const data = new FormData(form);
  const field = (name: string): string => {
    const value = data.get(name);
    return typeof value === "string" ? value : "";
  };
  return {
    title: field("title"),
    term: field("term"),
    description: field("description"),
  };
}

function submitButton(form: HTMLFormElement): HTMLButtonElement | null {
  return form.querySelector<HTMLButtonElement>("button[type='submit']");
}

/** クラスを作り、できたクラスのページへ移る (`/classes`)。 */
export function startCreateClassForm(form: HTMLFormElement): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        "/api/classes",
        "POST",
        readClassFields(form)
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

/** クラスの情報を書き換え、描き直す (`/c/[id]` の教員向け)。 */
export function startEditClassForm(
  form: HTMLFormElement,
  classId: string
): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        `/api/classes/${encodeURIComponent(classId)}`,
        "PATCH",
        readClassFields(form)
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
  "・参加済みの学生はそのまま残ります",
].join("\n");

/**
 * 招待 URL の欄 (`/c/[id]` の教員向け)。コピーと作り直し。
 *
 * `root` の中に、URL を出す `input[data-invite-url]`・`[data-invite-copy]`・
 * `[data-invite-regenerate]`・`[data-form-status]` を置く。
 */
export function startInvitePanel(root: HTMLElement, classId: string): void {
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
        `/api/classes/${encodeURIComponent(classId)}`,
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
        classJoinPath(classId, token),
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

/** 招待ページの「参加する」。参加できたらクラスページへ移る。 */
export function startJoinButton(
  button: HTMLButtonElement,
  classId: string,
  inviteToken: string
): void {
  const root = button.closest("[data-join]") ?? document.body;
  button.addEventListener("click", () => {
    void whileBusy(button, async () => {
      const result = await sendJson(
        `/api/classes/${encodeURIComponent(classId)}/join`,
        "POST",
        { token: inviteToken }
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
