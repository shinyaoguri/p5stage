/**
 * スタジオ (#207 / #282 / #283 / #291) の画面の操作。作成・編集・見える範囲と参加の仕方・
 * 招待 URL の作り直しとコピー・参加・コレクションの作成と並び。作品を出すダイアログは
 * `entry-dialog.ts`、コレクションの「…」メニューは `collection-menu.ts` (#397)。
 *
 * どれも同一オリジンの JSON API を叩くだけ (出どころの検査は API 側 — ADR 0008)。
 * 結果は画面の中の文で知らせる (`[data-form-status]`)。トーストにしないのは、
 * 失敗の理由 (「タイトルを入れてください」など) が直すまで要る**今の状態**だから。
 */

import {
  deadlineFromLocalValue,
  deadlineToLocalValue,
} from "../../lib/studios/deadline";
import { widening } from "../../lib/studios/access";
import { createdCollectionId } from "../../lib/studios/collection-page";
import {
  studioCollectionPath,
  studioJoinPath,
  studioPath,
} from "../../lib/studios/paths";
import {
  JOIN_POLICIES,
  STUDIO_VISIBILITIES,
  type JoinPolicy,
  type StudioVisibility,
} from "../../lib/studios/studio";
import { askConfirm, type ConfirmOptions } from "../ui/confirm-dialog";
import { askIrreversible } from "../ui/irreversible-confirm";
import { readApiFailure } from "../legal/terms-required";
import { siteMessages } from "../../lib/i18n/site";
import { pageLocale } from "../ui/page-locale";

const common = siteMessages(pageLocale());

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
      message: common.sendOffline,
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
      message: common.loggedOut,
      code,
      termsVersion,
    };
  }
  return {
    ok: false,
    message: message ?? common.sendFailed(response.status),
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
 */
export function startEditStudioForm(
  form: HTMLFormElement,
  studioId: string
): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    // 名前の入力例 (#538)。設定ページの編集の欄にだけある。
    const hint = form.querySelector("input[name='nameHint']");
    const nameHint = hint instanceof HTMLInputElement ? hint.value : null;
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}`,
        "PATCH",
        {
          ...readStudioFields(form),
          ...(nameHint === null ? {} : { nameHint }),
        }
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

/** 主催の操作を提供していない環境での確認 (#1172)。編集も開け直しもできない。 */
const ARCHIVE_ONLY_CONFIRM: ConfirmOptions = {
  ...ARCHIVE_CONFIRM,
  points: [
    "作品を出す・取り下げる・新しく参加する、ができなくなります",
    "ページはこれまでどおり読めます",
    "この環境では開け直せません",
  ],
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
    const confirm =
      root.dataset.reopenable === undefined
        ? ARCHIVE_ONLY_CONFIRM
        : ARCHIVE_CONFIRM;
    if (archived && !(await askConfirm(confirm))) return;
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
 * 見える範囲を広げる前の確認 (ADR 0043 の決定 6・ADR 0116 の決定 1)。これから起きることと、
 * 起きないこと (これまでの限定公開の作品は外に出ない) を両方言う。押すボタンはどれも「広げる」。
 */
const OUTWARD_POINTS = [
  "これから出される作品は、URL を知る人なら誰でも (ログインしていなくても) 見られます",
  "これまでに出された限定公開の作品は、外からは見えないままです (作者が出し直すと見えるようになります)",
  "公開の作品と、主催・メンバーの人数は外から見えます",
] as const;

export const WIDENING_CONFIRM: ConfirmOptions = {
  title: "見える範囲を「URL を知る人」に広げますか",
  body: [],
  points: [...OUTWARD_POINTS],
  confirmLabel: "広げる",
};

/** 一覧に載ることを伝える 1 行。`public` へ広げるどの確かめにも添える。 */
const LISTED_POINT =
  "スタジオの一覧・トップの棚・サイトの検索に載り、誰でも見つけられるようになります (題・主催・受付中の回・作品数が並びます)";

/** 所属者だけから一度に「公開」へ広げる前の確認。外に開くことと一覧に載ることの両方を言う。 */
export const WIDENING_TO_PUBLIC_CONFIRM: ConfirmOptions = {
  ...WIDENING_CONFIRM,
  title: "見える範囲を「公開」に広げますか",
  points: [LISTED_POINT, ...OUTWARD_POINTS],
};

/**
 * 「URL を知る人」から「公開」へ広げる前の確認 (ADR 0116)。外から見える作品は変わらず、
 * 見つけられるようになることだけが変わる。
 */
export const LISTING_CONFIRM: ConfirmOptions = {
  title: "スタジオを「公開」にして一覧に載せますか",
  body: [],
  points: [
    LISTED_POINT,
    "外から見える作品は変わりません (これまでに出された限定公開の作品は、外からは見えないままです)",
  ],
  confirmLabel: "広げる",
};

/** 範囲の変え方に合う確認。広げないなら null。 */
export function wideningConfirm(
  from: StudioVisibility,
  to: StudioVisibility
): ConfirmOptions | null {
  const kind = widening(from, to);
  if (kind === "listed") return LISTING_CONFIRM;
  if (kind === "outward") {
    return to === "public" ? WIDENING_TO_PUBLIC_CONFIRM : WIDENING_CONFIRM;
  }
  return null;
}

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
 * 「誰でも参加できる」は「URL を知る人」か「公開」のときだけ選べる (所属者だけのページは誰も
 * 「参加する」を押せない)。範囲を「所属者だけ」に戻したら、参加の仕方も招待 URL に戻す。
 * 広げる操作では、送る前に確かめる (`wideningConfirm`)。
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
    const canOpen = visibility !== null && visibility !== "members";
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
    const confirm = wideningConfirm(current, visibility);
    if (confirm !== null && !(await askConfirm(confirm))) return;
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
  // 参加するときに名乗る名前 (#538 / ADR 0082)。任意で、空なら名乗らずに参加する。
  const nameInput = root.querySelector("input[name='memberName']");
  button.addEventListener("click", () => {
    const name =
      nameInput instanceof HTMLInputElement ? nameInput.value.trim() : "";
    void whileBusy(button, async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}/join`,
        "POST",
        {
          ...(inviteToken === null ? {} : { token: inviteToken }),
          ...(name === "" ? {} : { name }),
        }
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

// --- スタジオの中だけの名前 (#538 / ADR 0082) ----------------------------------

/**
 * スタジオのページの「あなたの名前」。名乗る・変える・消す (空にして保存) を
 * `PUT /api/studios/:id/name` で送り、読み直して名簿などに映す。
 */
export function startMemberNameForm(
  form: HTMLFormElement,
  studioId: string
): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = new FormData(form).get("memberName");
    void whileBusy(submitButton(form), async () => {
      const result = await sendJson(
        `/api/studios/${encodeURIComponent(studioId)}/name`,
        "PUT",
        { name: typeof value === "string" ? value : "" }
      );
      if (!result.ok) {
        setStatus(form, result.message, "error");
        return;
      }
      location.reload();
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
 * 締切と受付の開始 (#530) の欄を、ページが描いた値 (`data-deadline` のミリ秒) から
 * このブラウザの時刻帯で埋める。
 */
function fillDeadline(form: HTMLFormElement): void {
  for (const input of form.querySelectorAll<HTMLInputElement>(
    "input[data-deadline]"
  )) {
    const initial = input.dataset.deadline;
    if (initial !== undefined && initial !== "") {
      input.value = deadlineToLocalValue(Number(initial));
    }
  }
}

/**
 * コレクションのフォームを、ページが描いた値に戻す (ダイアログをやめたとき — #397)。
 * 締切は `reset()` では空に戻るので埋め直し、前の失敗の文も消す。
 */
export function resetCollectionForm(form: HTMLFormElement): void {
  form.reset();
  fillDeadline(form);
  setStatus(form, "", "info");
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
  fillDeadline(form);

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
    const opensAt = deadlineFromLocalValue(text("opens"));
    if (opensAt === undefined) {
      setStatus(form, "受付の開始の日時が読めません", "error");
      return;
    }
    const payload = {
      title: text("title"),
      description: text("description"),
      deadlineAt,
      // 受付の開始と、締切で受付を止めるか (#530)。締切との整合はサーバが確かめる。
      opensAt,
      closeAtDeadline: data.get("closeAtDeadline") !== null,
      // 公開作品だけを受け付けるか (#532)。
      publicOnly: data.get("publicOnly") !== null,
      // 作業中を見せ合うか (#859)。
      shareWork: data.get("shareWork") !== null,
      // 1 人が出せる作品の数 (#531)。空なら無制限。範囲はサーバが確かめる。
      entryLimit:
        text("entryLimit").trim() === "" ? null : Number(text("entryLimit")),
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
      // 足したら、できたコレクションのページへ移る (#917。スタジオのページはフォルダの一覧で、
      // 中身はコレクションのページで見る)。id が読めなければ読み直すだけにする。
      const created = createdCollectionId(result.body);
      if (collectionId === undefined && created !== null) {
        location.assign(studioCollectionPath(studioId, created));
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
 * コレクションの「メンバーに見せる」(主催だけのコレクション — #273)。押すと確かめてから
 * 見せ、ページを読み直す。失敗は `status` の中の文で言う。
 */
export async function revealCollection(
  studioId: string,
  collectionId: string,
  status: Element
): Promise<void> {
  if (!(await askConfirm(REVEAL_CONFIRM))) return;
  const result = await sendJson(
    `${collectionUrl(studioId, collectionId)}/reveal`,
    "POST"
  );
  if (!result.ok) {
    setStatus(status, result.message, "error");
    return;
  }
  location.reload();
}

/** 結果を発表する前の確かめ (#533 / ADR 0093 の決定 3)。 */
export const PUBLISH_RESULTS_CONFIRM: ConfirmOptions = {
  title: "結果を発表しますか",
  body: [],
  points: [
    "付けた印がメンバーに見え、印のある作品が印の順に先頭へ並びます",
    "主催だけが見るコレクションなら、出された作品もメンバー全員に見えるようになります",
    "発表した後も「結果を伏せる」で戻せます",
  ],
  confirmLabel: "発表する",
};

/** 結果を伏せる前の確かめ (#533)。 */
export const UNPUBLISH_RESULTS_CONFIRM: ConfirmOptions = {
  title: "結果を伏せますか",
  body: [],
  points: [
    "印は主催だけに見えるように戻り、並びも出した順に戻ります",
    "出された作品の見え方は変わりません (主催だけには戻しません)",
  ],
  confirmLabel: "伏せる",
};

/**
 * コレクションの結果を発表する・伏せる (#533 / ADR 0093)。押すと確かめてから送り、ページを
 * 読み直す。失敗は `status` の中の文で言う。
 */
export async function setResultsPublished(
  studioId: string,
  collectionId: string,
  published: boolean,
  status: Element
): Promise<void> {
  const confirm = published
    ? PUBLISH_RESULTS_CONFIRM
    : UNPUBLISH_RESULTS_CONFIRM;
  if (!(await askConfirm(confirm))) return;
  const result = await sendJson(
    `${collectionUrl(studioId, collectionId)}/results`,
    published ? "POST" : "DELETE"
  );
  if (!result.ok) {
    setStatus(status, result.message, "error");
    return;
  }
  location.reload();
}

/**
 * コレクションを削除する。確かめてから消し、スタジオのページへ移る (消したコレクションの
 * ページは読み直しても 404 になる — #917)。
 */
export async function deleteCollection(
  studioId: string,
  collectionId: string,
  status: Element
): Promise<void> {
  if (!(await askIrreversible(DELETE_COLLECTION_CONFIRM))) return;
  const result = await sendJson(
    collectionUrl(studioId, collectionId),
    "DELETE"
  );
  if (!result.ok) {
    setStatus(status, result.message, "error");
    return;
  }
  location.assign(studioPath(studioId));
}

/**
 * 設定ページの「コレクションの並び」(#397 / ADR 0086)。
 *
 * 「上へ / 下へ」は画面の中で並びを入れ替えるだけで、送るのは「並びを保存」を押したとき
 * 1 回 (`PUT /api/studios/:id/collections`)。押すたびに読み直していた頃の、回が多いと何度も
 * 待たされる手間を無くす。`root` の中の `[data-order-item]` (`data-collection-id` を持つ) が
 * 並びの行。
 */
export function startCollectionOrder(
  root: HTMLElement,
  studioId: string
): void {
  const list = root.querySelector<HTMLElement>("[data-order-list]");
  const save = root.querySelector<HTMLButtonElement>("[data-order-save]");
  if (list === null || save === null) return;

  const items = (): HTMLElement[] => [
    ...list.querySelectorAll<HTMLElement>("[data-order-item]"),
  ];
  const order = (): string[] =>
    items().flatMap((item) => {
      const id = item.dataset.collectionId;
      return id === undefined ? [] : [id];
    });
  const initial = order().join(" ");

  /** 端の行のボタンを止め、並びが変わったときだけ保存を押せるようにする。 */
  const refresh = (): void => {
    const rows = items();
    rows.forEach((item, index) => {
      const up = item.querySelector<HTMLButtonElement>("[data-move='up']");
      const down = item.querySelector<HTMLButtonElement>("[data-move='down']");
      if (up !== null) up.disabled = index === 0;
      if (down !== null) down.disabled = index === rows.length - 1;
    });
    save.disabled = order().join(" ") === initial;
  };

  list.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
      "button[data-move]"
    );
    const item = button?.closest<HTMLElement>("[data-order-item]");
    if (!button || !item) return;
    if (button.dataset.move === "up") {
      const previous = item.previousElementSibling;
      if (previous !== null) list.insertBefore(item, previous);
    } else {
      const next = item.nextElementSibling;
      if (next !== null) list.insertBefore(next, item);
    }
    refresh();
    // 押したボタンが端で止まったら、行の中のもう一方へフォーカスを移す (行き場を失わない)。
    if (button.disabled) {
      item
        .querySelector<HTMLButtonElement>("button[data-move]:not(:disabled)")
        ?.focus();
    } else {
      button.focus();
    }
    setStatus(root, "", "info");
  });

  save.addEventListener("click", () => {
    void whileBusy(save, async () => {
      const result = await sendJson(collectionsUrl(studioId), "PUT", {
        order: order(),
      });
      if (!result.ok) {
        setStatus(root, result.message, "error");
        return;
      }
      location.reload();
    });
  });

  refresh();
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
    void askIrreversible({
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
      void askIrreversible({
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
    void askIrreversible({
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
