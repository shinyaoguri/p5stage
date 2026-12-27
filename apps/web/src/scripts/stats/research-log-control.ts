/**
 * プライバシーポリシーの「研究用の記録」の節の、アカウントの記録の操作 (#1343 / ADR 0815 決定 4)。
 *
 * 止める・再開する・全部ダウンロードする・全部消す。ダウンロードはただのリンク (HTML の側)。
 * ページは誰にでも同じ HTML を返すので、ログインしているかと今の設定はここで引く。引けないときは、
 * 止めたつもりにさせないよう、操作を出さずに確かめられないと言う。
 */

import { legalMessages } from "../../lib/i18n/legal";
import { askIrreversible } from "../ui/irreversible-confirm";
import { pageLocale } from "../ui/page-locale";

type State = "guest" | "on" | "off" | "unavailable";

const RECORDING = "/api/research/recording";

async function readState(): Promise<State> {
  try {
    const session = await fetch("/api/auth/session", {
      headers: { Accept: "application/json" },
    });
    if (!session.ok) return "unavailable";
    const { user } = (await session.json()) as { user: unknown };
    if (user === null) return "guest";
    const response = await fetch(RECORDING);
    if (!response.ok) return "unavailable";
    const { recording } = (await response.json()) as { recording?: unknown };
    if (typeof recording !== "boolean") return "unavailable";
    return recording ? "on" : "off";
  } catch {
    return "unavailable";
  }
}

async function succeeds(url: string, init: RequestInit): Promise<boolean> {
  try {
    return (await fetch(url, init)).ok;
  } catch {
    return false;
  }
}

export async function mountResearchLogControl(
  root: HTMLElement
): Promise<void> {
  const t = legalMessages(pageLocale());
  const result = root.querySelector<HTMLElement>("[data-log-result]");
  const say = (text: string): void => {
    if (result) result.textContent = text;
  };
  const render = (state: State): void => {
    root.dataset.state = state;
    for (const el of root.querySelectorAll<HTMLElement>("[data-log-show]")) {
      el.hidden = !(el.dataset.logShow ?? "").split(" ").includes(state);
    }
  };
  const button = (action: string) =>
    root.querySelector<HTMLButtonElement>(`[data-log-action="${action}"]`);

  const change = async (recording: boolean): Promise<void> => {
    const pressed = button(recording ? "resume" : "stop");
    if (!pressed || pressed.disabled) return;
    pressed.disabled = true;
    const saved = await succeeds(RECORDING, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recording }),
    });
    pressed.disabled = false;
    say(saved ? "" : t.logFailed);
    if (!saved) return;
    render(recording ? "on" : "off");
    // 押したボタンは隠れるので、代わりに出たボタンへ移す。
    button(recording ? "stop" : "resume")?.focus();
  };
  button("stop")?.addEventListener("click", () => void change(false));
  button("resume")?.addEventListener("click", () => void change(true));
  button("erase")?.addEventListener("click", () => {
    say("");
    void askIrreversible({
      title: t.logEraseTitle,
      body: t.logEraseBody,
      confirmLabel: t.logErase,
      danger: true,
      run: async () =>
        (await succeeds("/api/research/log", { method: "DELETE" }))
          ? null
          : t.logFailed,
    }).then((erased) => {
      if (erased) say(t.logErased);
    });
  });

  render(await readState());
}
