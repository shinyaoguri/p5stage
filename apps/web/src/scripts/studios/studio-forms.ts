/**
 * スタジオ (#207 / #282 / #283 / #291) の画面の操作。作成・編集・見える範囲と参加の仕方・
 * 招待 URL の作り直しとコピー・参加・作品を出すときの既定のライセンスの知らせ。
 *
 * どれも同一オリジンの JSON API を叩くだけ (出どころの検査は API 側 — ADR 0008)。
 * 結果は画面の中の文で知らせる (`[data-form-status]`)。トーストにしないのは、
 * 失敗の理由 (「タイトルを入れてください」など) が直すまで要る**今の状態**だから。
 */

import {
  deadlineFromLocalValue,
  deadlineToLocalValue,
} from "../../lib/studios/deadline";
import { isLicense, type License } from "../../lib/sketches/license";
import { isWidening } from "../../lib/studios/access";
import {
  studioLicenseAdvice,
  type StudioLicenseAdvice,
} from "../../lib/studios/license";
import { studioJoinPath } from "../../lib/studios/paths";
import {
  JOIN_POLICIES,
  STUDIO_VISIBILITIES,
  type JoinPolicy,
  type StudioVisibility,
} from "../../lib/studios/studio";
import { confirmTerms } from "../legal/terms-dialog";
import { askConfirm, type ConfirmOptions } from "../ui/confirm-dialog";
import { readApiFailure, retryAfterTerms } from "../legal/terms-required";

import { chosenAdviceLicense, licenseAdviceNodes } from "./license-advice";

/**
 * API の応答。失敗のときは利用者に見せる文言を `message` に入れて返す。
 *
 * 失敗の `code` は API のエラーの種類 (通信の失敗では null)。`termsVersion` は利用規約への
 * 同意が要ると断られたときの、同意を求めている版 (#290)。
 */
export type ApiResult =
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly message: string;
      readonly code: string | null;
      readonly termsVersion: string | null;
    };

export async function sendJson(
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
export function termsVersionOf(result: ApiResult): string | null {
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

/**
 * スタジオの情報を書き換え、描き直す (`/studios/[id]` の主催向け)。
 *
 * 既定のライセンスの欄があれば一緒に送る (空は勧めない — ADR 0044 の決定 6)。
 */
export function startEditStudioForm(
  form: HTMLFormElement,
  studioId: string
): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const select = form.querySelector("select[name='defaultLicense']");
    const license = select instanceof HTMLSelectElement ? select : null;
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}`,
        "PATCH",
        license === null
          ? readStudioFields(form)
          : { ...readStudioFields(form), defaultLicense: license.value }
      );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      location.reload();
    });
  });
}

/** 受付を閉じる前の確認 (#272)。止まることと、残ること・戻せることを両方言う。 */
export const ARCHIVE_CONFIRM: ConfirmOptions = {
  title: "受付を閉じますか",
  body: [],
  points: [
    "作品を出す・取り下げる・新しく参加する、ができなくなります",
    "ページはこれまでどおり読め、主催はスタジオの編集を続けられます",
    "いつでも開け直せます",
  ],
  confirmLabel: "受付を閉じる",
};

/**
 * 受付を閉じる / 開け直す (#272)。閉じるときだけ確かめる (開け直すのは元に戻す操作)。
 * 変わればページを描き直す (作品を出す欄の出し入れも変わる)。
 */
export function startArchiveToggle(root: HTMLElement, studioId: string): void {
  const button = root.querySelector("button[data-archive-toggle]");
  if (!(button instanceof HTMLButtonElement)) return;
  button.addEventListener("click", () => void toggle());
  const toggle = async (): Promise<void> => {
    const archived = button.dataset.archiveToggle === "close";
    if (archived && !(await askConfirm(ARCHIVE_CONFIRM))) return;
    await whileBusy(button, async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}`,
        "PATCH",
        { archived }
      );
      if (!result.ok) {
        setStatus(root, result.message, "error");
        return;
      }
      location.reload();
    });
  };
}

/** Gist のまとめての取得を許すときの確認 (#446 / ADR 0087)。 */
export const GIST_CLONE_CONFIRM: ConfirmOptions = {
  title: "作品の Gist をまとめて取得できるようにしますか",
  body: [],
  points: [
    "主催 (共同主催を含む) が、メンバーがこれから出す作品の Gist を、保存した全部の版ごと取得できるようになります",
    "参加の画面と作品を出す欄で、メンバーにそのことを知らせます",
    "許していない間に出された作品は、作者が出し直すまで対象になりません (前に許していた間に出された作品は、また対象になります)",
    "いつでも止められます",
  ],
  confirmLabel: "取得を許す",
};

/**
 * Gist のまとめての取得を許す / 止める (#446 / ADR 0087)。許すときだけ確かめる
 * (止めるのは渡す範囲を狭める操作)。変わればページを描き直す (取得のボタンの出し入れも変わる)。
 */
export function startGistCloneToggle(
  root: HTMLElement,
  studioId: string
): void {
  const button = root.querySelector("button[data-gist-clone-toggle]");
  if (!(button instanceof HTMLButtonElement)) return;
  button.addEventListener("click", () => void toggle());
  const toggle = async (): Promise<void> => {
    const gistClone = button.dataset.gistCloneToggle === "on";
    if (gistClone && !(await askConfirm(GIST_CLONE_CONFIRM))) return;
    await whileBusy(button, async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}`,
        "PATCH",
        { gistClone }
      );
      if (!result.ok) {
        setStatus(root, result.message, "error");
        return;
      }
      location.reload();
    });
  };
}

/** 次の回のために複製し、できたスタジオのページへ移る (#272)。 */
export function startDuplicateForm(
  form: HTMLFormElement,
  studioId: string
): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}/duplicate`,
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

/**
 * 見える範囲を広げる前の確認 (ADR 0043 の決定 6)。これから起きることと、起きないこと
 * (これまでの限定公開の作品は外に出ない) を両方言う。
 */
export const WIDENING_CONFIRM: ConfirmOptions = {
  title: "見える範囲を「URL を知る人」に広げますか",
  body: [],
  points: [
    "これから出される作品は、URL を知る人なら誰でも (ログインしていなくても) 見られます",
    "これまでに出された限定公開の作品は、外からは見えないままです (作者が出し直すと見えるようになります)",
    "公開の作品と、主催・メンバーの人数は外から見えます",
  ],
  confirmLabel: "広げる",
};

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
    void send();
  });
  const send = async (): Promise<void> => {
    const visibility = readChoice(form, "visibility", STUDIO_VISIBILITIES);
    const joinPolicy: JoinPolicy =
      readChoice(form, "joinPolicy", JOIN_POLICIES) ?? "invite";
    if (visibility === null) return;
    if (
      isWidening(current, visibility) &&
      !(await askConfirm(WIDENING_CONFIRM))
    ) {
      return;
    }
    await whileBusy(submitButton(form), async () => {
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
  };
}

/** 招待 URL を作り直す前の確認。何が起きて、何が起きないかを両方言う。 */
export const REGENERATE_CONFIRM: ConfirmOptions = {
  title: "招待 URL を作り直しますか",
  body: [],
  points: [
    "今の URL はすぐに使えなくなります",
    "参加済みのメンバーはそのまま残ります",
  ],
  confirmLabel: "作り直す",
  danger: true,
};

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
    void (async () => {
      if (!(await askConfirm(REGENERATE_CONFIRM))) return;
      await whileBusy(regenerate, async () => {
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
    })();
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
      hostsOnly: data.get("hostsOnly") !== null,
      // 雛形 (#276)。空なら雛形なし。作品にできるかはサーバが確かめる。
      template: text("template"),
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
export const DELETE_COLLECTION_CONFIRM: ConfirmOptions = {
  title: "このコレクションを削除しますか",
  body: "元に戻せません。",
  points: [
    "中に出された作品の記録 (出した日時・版) も消えます",
    "作品そのものは、それぞれの作者の手元に残ります",
  ],
  confirmLabel: "削除する",
  danger: true,
};

/** 並びの中でのコレクションの ID。ページに描かれた順。 */
function collectionOrder(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-collection]"),
  ].flatMap((item) => {
    const id = item.dataset.collectionId;
    return id === undefined ? [] : [id];
  });
}

/** 主催だけのコレクションを見せる前の確認 (#273)。一斉に見えることを言う。 */
export const REVEAL_CONFIRM: ConfirmOptions = {
  title: "出された作品をメンバー全員に見せますか",
  body: [],
  points: [
    "いま出ている作品が一斉に見えるようになります",
    "隠し直すには、コレクションの編集で「主催だけが見る」を付け直します",
  ],
  confirmLabel: "見せる",
};

/**
 * 主催だけのコレクションへ公開の作品を出す前の知らせ (#273 / ADR 0055)。
 * 出すことは止めない — 作品そのものの公開範囲はコレクションの設定とは別。
 */
export const PUBLIC_IN_HOSTS_ONLY_CONFIRM: ConfirmOptions = {
  title: "公開の作品のまま出しますか",
  body: [
    "公開の作品はフィードから誰でも見られます。",
    "このコレクションでは主催だけが見ますが、作品そのものは公開のままです。",
  ],
  confirmLabel: "このまま出す",
};

/**
 * コレクションの「上へ / 下へ / メンバーに見せる / 削除」(主催向け)。`root` はコレクション 1 つの操作欄で、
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

  const reveal = root.querySelector<HTMLButtonElement>("[data-reveal]");
  reveal?.addEventListener("click", () => {
    void (async () => {
      if (!(await askConfirm(REVEAL_CONFIRM))) return;
      await whileBusy(reveal, async () => {
        const result = await sendJson(
          `${collectionUrl(studioId, collectionId)}/reveal`,
          "POST"
        );
        if (!result.ok) {
          setStatus(root, result.message, "error");
          return;
        }
        location.reload();
      });
    })();
  });

  const remove = root.querySelector<HTMLButtonElement>(
    "[data-delete-collection]"
  );
  remove?.addEventListener("click", () => {
    void (async () => {
      if (!(await askConfirm(DELETE_COLLECTION_CONFIRM))) return;
      await whileBusy(remove, async () => {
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
    })();
  });
}

/**
 * 作品を出すフォーム。メンバーは自分の作品を選ぶ。主催は自分の作品を選ぶか、
 * 誰かの作品の URL を貼る (貼った方を優先する)。
 */
export function startEntryForm(form: HTMLFormElement, studioId: string): void {
  const collectionId = form.dataset.collectionId;
  if (collectionId === undefined) return;
  const studioLicense = form.dataset.studioLicense;
  const licenseChoice = isLicense(studioLicense)
    ? startLicenseAdvice(form, studioLicense)
    : null;
  startHideCodeToggle(form);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit();
  });
  const submit = async (): Promise<void> => {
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

    // 主催だけのコレクションでも、公開の作品はフィードから見える。知らせるだけで止めない。
    if (
      form.dataset.hostsOnly !== undefined &&
      sketch === chosen &&
      chosenVisibility(form) === "public" &&
      !(await askConfirm(PUBLIC_IN_HOSTS_ONLY_CONFIRM))
    ) {
      return;
    }
    // 無効にしたチェックは FormData に載らない (= 隠さない)。
    const hideCode = data.get("hideCode") !== null;

    // 貼った URL (主催が置く他人の作品) にはライセンスの知らせを出さない。
    const change =
      sketch === chosen && licenseChoice !== null ? licenseChoice() : null;

    await whileBusy(submitButton(form), async () => {
      // 出す前にライセンスを変える指定があれば、先に変える。断られたら出さない
      // (作者が「変えて出す」と決めたのに、変わらないまま出すことになるため)。
      if (change !== null) {
        const changed = await retryAfterTerms(
          () =>
            sendJson(
              `/api/sketches/${encodeURIComponent(change.sketchId)}/license`,
              "PUT",
              { license: change.license }
            ),
          termsVersionOf,
          confirmTerms
        );
        if (!changed.ok) {
          setStatus(
            form,
            `ライセンスを変えられなかったので、出していません: ${changed.message}`,
            "error"
          );
          return;
        }
      }

      // 作品を外へ出す操作なので、利用規約への同意が要ると断られうる (#290)。
      // 同意してもらえたら同じ操作を一度だけやり直す。
      const result = await retryAfterTerms(
        () =>
          sendJson(entriesUrl(studioId, collectionId), "POST", {
            sketch,
            hideCode,
            // 主催が Gist をまとめて取得できることを、この欄で知らせたか (#446)。
            gistCloneNotice:
              form.querySelector("[data-gist-clone-notice]") !== null,
          }),
        termsVersionOf,
        confirmTerms
      );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      location.reload();
    });
  };
}

/** 出す欄で選んでいる自分の作品の公開範囲。選んでいなければ undefined。 */
function chosenVisibility(form: HTMLFormElement): string | undefined {
  const select = form.querySelector("select[name='sketch']");
  if (!(select instanceof HTMLSelectElement)) return undefined;
  return select.selectedOptions[0]?.dataset.visibility;
}

/**
 * ピックの「コードを隠す」を、付けられるときだけ有効にする (#273 / ADR 0055)。
 *
 * 付けられるのは限定公開の作品だけ (`canHideCode`)。自分の作品から選んだときは
 * 選んだ作品の公開範囲で決める。URL を貼ったときはページの側では公開範囲が
 * 分からないので有効にして、API の答え (400) に任せる。
 */
function startHideCodeToggle(form: HTMLFormElement): void {
  const box = form.querySelector("input[name='hideCode']");
  if (!(box instanceof HTMLInputElement)) return;
  const reference = form.querySelector("input[name='reference']");
  const update = (): void => {
    const pasted =
      reference instanceof HTMLInputElement && reference.value.trim() !== "";
    box.disabled = !pasted && chosenVisibility(form) !== "unlisted";
  };
  form.addEventListener("input", update);
  form.addEventListener("change", update);
  update();
}

/** 出す前に変えるライセンス。 */
interface LicenseChange {
  readonly sketchId: string;
  readonly license: License;
}

/**
 * 作品を出す欄の、スタジオの既定のライセンスの知らせ (#291 / ADR 0044 の決定 6)。
 *
 * 選んだ作品の今のライセンスと変えられる範囲を `GET /api/sketches/:id/license` で引き
 * (派生の縛りは系譜をさかのぼらないと決まらない)、`studioLicenseAdvice` の答えで
 * `[data-license-advice]` に知らせを描く。引けなければ何も出さない (出すことは妨げない)。
 *
 * 既定に変えるかどうかは作者が選ぶ。「既定に変える」のチェックは外した状態で出す —
 * ライセンスの変更は Gist にも書く、作者の明示の操作にする。
 *
 * 返す関数は、出す前に変えるライセンスを答える (変えないなら null)。
 */
function startLicenseAdvice(
  form: HTMLFormElement,
  studioLicense: License
): () => LicenseChange | null {
  // 型引数で絞らず `instanceof` で確かめる。Worker の型 (HTMLRewriter の `Element`) と
  // 重なる型検査の中で、`HTMLSelectElement` を型引数に渡せないため。
  const select = form.querySelector("select[name='sketch']");
  const box = form.querySelector<HTMLElement>("[data-license-advice]");
  if (!(select instanceof HTMLSelectElement) || box === null) return () => null;

  let shown: { sketchId: string; advice: StudioLicenseAdvice } | null = null;
  // 選び直したときに、前の作品への応答で描き直さないための番号。
  let request = 0;

  const render = async (): Promise<void> => {
    const ticket = ++request;
    const sketchId = select.value;
    shown = null;
    box.replaceChildren();
    box.hidden = true;
    if (sketchId === "") return;

    let current: { license: License | null; options: License[] };
    try {
      const response = await fetch(
        `/api/sketches/${encodeURIComponent(sketchId)}/license`
      );
      if (!response.ok) return;
      const body = (await response.json()) as {
        license?: unknown;
        options?: unknown;
      };
      current = {
        license: isLicense(body.license) ? body.license : null,
        options: Array.isArray(body.options)
          ? body.options.filter(isLicense)
          : [],
      };
    } catch {
      return;
    }
    if (ticket !== request) return;

    const advice = studioLicenseAdvice(
      studioLicense,
      current.license,
      current.options
    );
    shown = { sketchId, advice };
    const nodes = licenseAdviceNodes(advice);
    if (nodes.length === 0) return;
    box.replaceChildren(...nodes);
    box.hidden = false;
  };

  select.addEventListener("change", () => void render());
  void render();

  return () => {
    if (shown === null || shown.sketchId !== select.value) return null;
    const { advice, sketchId } = shown;
    const license = chosenAdviceLicense(box, advice);
    return license === null ? null : { sketchId, license };
  };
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
    void askConfirm({
      title: "この作品をコレクションから外しますか",
      body: "作品そのものは消えません。",
      confirmLabel: "外す",
      run: async () => {
        const result = await sendJson(
          `${entriesUrl(studioId, collectionId)}/${encodeURIComponent(sketchId)}`,
          "DELETE"
        );
        if (!result.ok) return result.message;
        location.reload();
        return null;
      },
    });
  });
}

// --- 共同主催 (#271) -----------------------------------------------------------

/** 名簿のボタンの種類 (`hostActions` の答え)。 */
type HostButtonAction = "promote" | "remove" | "stepDown";

function isHostButtonAction(
  value: string | undefined
): value is HostButtonAction {
  return value === "promote" || value === "remove" || value === "stepDown";
}

/** 押す前の確認。何ができるようになるか・何が残るかを言う。 */
function hostChangeConfirm(
  action: HostButtonAction,
  login: string
): Omit<ConfirmOptions, "run"> {
  switch (action) {
    case "promote":
      return {
        title: `${login} さんを主催にしますか`,
        body: "コレクションの編集や作品の整理、招待 URL の作り直しができるようになります。",
        confirmLabel: "主催にする",
      };
    case "remove":
      return {
        title: `${login} さんを主催から外しますか`,
        body: "メンバーに戻り、出した作品と所属はそのままです。",
        confirmLabel: "主催から外す",
      };
    case "stepDown":
      return {
        title: "主催を降りますか",
        body: "メンバーに戻り、出した作品と所属はそのままです。主催に戻るには作成者に頼んでください。",
        confirmLabel: "主催を降りる",
      };
  }
}

/**
 * 名簿の「主催にする」「主催から外す」「主催を降りる」(#271)。どのボタンを出すかは
 * ページが `hostActions` で決める。押すと確かめてから送り、立場が変わればページを
 * 描き直す (主催の欄の出し入れも変わる)。
 */
export function startHostButtons(root: HTMLElement, studioId: string): void {
  root.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest(
      "button[data-host-change]"
    );
    if (!(button instanceof HTMLButtonElement)) return;
    const { hostChange, userId, login } = button.dataset;
    if (!isHostButtonAction(hostChange) || userId === undefined) return;
    void askConfirm({
      ...hostChangeConfirm(hostChange, login ?? ""),
      run: async () => {
        const result = await sendJson(
          `/api/studios/${encodeURIComponent(studioId)}/members/${encodeURIComponent(userId)}`,
          "PUT",
          { role: hostChange === "promote" ? "host" : "member" }
        );
        if (!result.ok) return result.message;
        location.reload();
        return null;
      },
    });
  });
}

// --- 削除と、メンバーを外す (#364 / ADR 0072) ------------------------------------

/** メンバーを外す前の確認。外した後に何が起き、何が残るかを言う。 */
export function removeMemberConfirm(
  login: string
): Omit<ConfirmOptions, "run"> {
  return {
    title: `${login} さんをスタジオから外しますか`,
    body: [],
    points: [
      "名簿から外れ、作品を出すこともできなくなります",
      "招待 URL から参加し直すことはできません。戻すときは、この設定の「外した人」から戻します",
      "これまでに出した作品はコレクションに残ります。下げるときは作品ごとに外してください",
    ],
    confirmLabel: "外す",
    danger: true,
  };
}

/**
 * 設定の「メンバー」欄 (#364)。メンバーの行の「外す」(`[data-member-remove]`) と、外した人の
 * 行の「戻す」(`[data-member-restore]`)。どちらも済んだらページを描き直す。戻すのは外した
 * ことを元に戻す操作なので確かめない。
 */
export function startMemberRemoval(root: HTMLElement, studioId: string): void {
  const base = `/api/studios/${encodeURIComponent(studioId)}`;
  root.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const remove = target?.closest<HTMLButtonElement>(
      "button[data-member-remove]"
    );
    if (remove) {
      const { userId, login } = remove.dataset;
      if (userId === undefined) return;
      void askConfirm({
        ...removeMemberConfirm(login ?? ""),
        run: async () => {
          const result = await sendJson(
            `${base}/members/${encodeURIComponent(userId)}`,
            "DELETE"
          );
          if (!result.ok) return result.message;
          location.reload();
          return null;
        },
      });
      return;
    }

    const restore = target?.closest<HTMLButtonElement>(
      "button[data-member-restore]"
    );
    if (!restore) return;
    const { userId } = restore.dataset;
    if (userId === undefined) return;
    void whileBusy(restore, async () => {
      const result = await sendJson(
        `${base}/removals/${encodeURIComponent(userId)}`,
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

/** スタジオを削除する前の確認。見えなくなるものと、残るものを両方言う。 */
export function deleteStudioConfirm(
  title: string
): Omit<ConfirmOptions, "run"> {
  return {
    title: `「${title}」を削除しますか`,
    body: [],
    points: [
      "スタジオのページ・コレクション・招待 URL は、主催にもメンバーにも見えなくなります",
      "出された作品は作者のもので、作品ページや作者の一覧には今までどおり残ります",
      "削除した後に、この画面から戻すことはできません",
    ],
    confirmLabel: "削除する",
    danger: true,
  };
}

/** 設定の「スタジオを削除」(#364)。作成者にだけ出る。消せたらスタジオの一覧へ移る。 */
export function startDeleteStudio(
  root: HTMLElement,
  studioId: string,
  title: string,
  afterPath: string
): void {
  const button = root.querySelector("button[data-studio-delete]");
  if (!(button instanceof HTMLButtonElement)) return;
  button.addEventListener("click", () => {
    void askConfirm({
      ...deleteStudioConfirm(title),
      run: async () => {
        const result = await sendJson(
          `/api/studios/${encodeURIComponent(studioId)}`,
          "DELETE"
        );
        if (!result.ok) return result.message;
        location.assign(afterPath);
        return null;
      },
    });
  });
}
