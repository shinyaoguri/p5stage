/** Cast の操作画面のつなぎ込み (#1213)。骨格は `components/cast/CastConsole.astro`。 */

import {
  castRunOrigin,
  type ReceiverState,
  type SketchOriginTemplate,
} from "@p5stage/shared";

import type { Stage } from "../../lib/stages/model";
import { CastApi, readWorkReference, type CastWork } from "./cast-api";
import { MainWindow } from "./main-window";
import { OutputWindow } from "./output-window";
import { Performance } from "./performance";
import { castShortcut } from "./shortcut";

type Panel = "works" | "output";

const PANEL_TITLES: Record<Panel, string> = {
  works: "作品",
  output: "出力",
};

const RECEIVER_LABELS: Record<ReceiverState, string> = {
  waiting: "作品の描画を待っています",
  showing: "映しています",
  blocked:
    "この作品の映像は読み取れません (外部の画像が読み取りを許していない可能性があります)",
  failed: "この窓では映像を描けません (WebGL を使えません)",
};

export function setUpConsole(root: HTMLElement): void {
  const find = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const found = root.querySelector<T>(selector);
    if (found === null) throw new Error(`部品がありません: ${selector}`);
    return found;
  };
  const part = (name: string) => find(`[data-part="${name}"]`);
  const control = (name: string) =>
    find<HTMLButtonElement>(`[data-control="${name}"]`);
  /** 読み上げる欄なので、変わったときだけ書く。空なら欄ごと隠す。 */
  const setText = (element: HTMLElement, text: string) => {
    if (element.textContent !== text) element.textContent = text;
    element.hidden = text === "";
  };

  const web = root.dataset.webOrigin ?? "";
  const runTemplate = JSON.parse(
    root.dataset.runTemplate ?? "null"
  ) as SketchOriginTemplate | null;
  const api = new CastApi(web);

  let panel: Panel | null = "works";
  let selected: CastWork | null = null;
  let rendered = false;
  /** 主の窓・出力窓で気付いたこと。 */
  let stalled = false;
  let warning = "";

  const main = new MainWindow(part("frame"), part("canvas"), {
    onRendered: () => {
      rendered = true;
      render();
    },
    onStalled: (next) => {
      stalled = next;
      render();
    },
    onError: (message) => {
      warning = message;
      render();
    },
  });
  const output = new OutputWindow({
    onChange: () => render(),
    onClosedByPhase: () => {
      warning = "この環境では Cast を使えないため、出力窓を閉じました";
      render();
    },
    onKeydown: (event) => onKeydown(event),
  });
  const performance = new Performance(
    (id, signal) => api.perform(id, signal),
    {
      show(program) {
        if (runTemplate === null) return;
        rendered = false;
        stalled = false;
        // 前の作品の知らせを残さない。出力窓を開けなかった知らせは、開くまで残す。
        if (output.isOpen) warning = "";
        // 読み込むたびに使い捨てのオリジンを替える。前の作品が止まらなくなっていても道連れに
        // ならず、前の作品が置いたデータも読めない (ADR 0081 決定 5)。
        const runOrigin = castRunOrigin(runTemplate);
        main.load(program, runOrigin);
        output.show(runOrigin);
      },
      black: (on) => output.black(on),
      end() {
        output.show(null);
        output.black(false);
        output.close();
        main.clear();
      },
    },
    () => render()
  );

  function stateLabel(): string {
    const { playing, starting } = performance.state;
    if (starting !== null) return "映せるか確かめています…";
    if (playing === null) return "映していません";
    if (!rendered) return "作品を読み込んでいます…";
    return output.isOpen
      ? "映しています"
      : "作品は動いています。出力窓を開くと映ります";
  }

  function render(): void {
    const { playing, starting, black, refusal } = performance.state;

    part("title").textContent = playing?.title ?? "作品を選んでください";
    part("author").textContent = playing?.author ?? "";
    setText(part("state"), stateLabel());
    setText(
      part("warning"),
      stalled
        ? "作品が応えなくなりました。別の作品に差し替えるか、終了してください"
        : warning
    );
    setText(
      part("refusal"),
      refusal === null
        ? ""
        : `${refusal.message}${playing === null ? "" : "。今の映像を続けています"}`
    );

    root.toggleAttribute("data-black", black);
    part("cover").hidden = !black;
    part("black").hidden = !black;
    part("blackout-label").textContent = black ? "黒を解く" : "ブラックアウト";
    control("blackout").setAttribute("aria-pressed", String(black));
    control("end").disabled =
      playing === null && starting === null && !output.isOpen;

    part("surface").hidden = panel === null;
    if (panel !== null) part("surface-title").textContent = PANEL_TITLES[panel];
    for (const name of ["works", "output"] as const) {
      const toggle = find(`[data-panel-toggle="${name}"]`);
      toggle.setAttribute("aria-expanded", String(panel === name));
      toggle.classList.toggle("is-active", panel === name);
      find(`[data-panel="${name}"]`).hidden = panel !== name;
    }

    part("selected").hidden = selected === null;
    part("selected-title").textContent = selected?.title ?? "";
    part("selected-author").textContent = selected?.author ?? "";
    control("start").textContent = playing === null ? "映す" : "差し替える";
    control("start").disabled = starting !== null;

    const count = `${output.isOpen ? 1 : 0}/1`;
    part("output-count").textContent = count;
    find('[data-panel-toggle="output"]').setAttribute(
      "aria-label",
      `出力 ${count}`
    );
    control("output").textContent = output.isOpen ? "閉じる" : "開く";
    setText(
      part("output-state"),
      !output.isOpen
        ? "開いていません"
        : output.receiverState === null
          ? "開いています"
          : RECEIVER_LABELS[output.receiverState]
    );
  }

  function openOutput(): void {
    warning = output.open()
      ? ""
      : "出力窓を開けませんでした。ブラウザのポップアップの設定で、このサイトを許可してください";
    render();
  }

  function showPanel(next: Panel | null): void {
    const inside = part("surface").contains(document.activeElement);
    const opener = panel;
    panel = next;
    render();
    if (next === null && inside && opener !== null) {
      find(`[data-panel-toggle="${opener}"]`).focus();
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    const action = castShortcut(event);
    if (action === null) return;
    event.preventDefault();
    // 押しっぱなしで点滅させない。
    if (event.repeat) return;
    if (action === "blackout") {
      performance.setBlack(!performance.state.black);
    } else showPanel(null);
  }

  async function select(id: string): Promise<void> {
    setText(part("select-error"), "");
    const answer = await api.select(id);
    if (answer.ok) selected = answer.value;
    else setText(part("select-error"), answer.refusal.message);
    render();
  }

  window.addEventListener("keydown", onKeydown);
  control("blackout").addEventListener("click", () =>
    performance.setBlack(!performance.state.black)
  );
  control("end").addEventListener("click", () => {
    warning = "";
    stalled = false;
    performance.end();
  });
  control("close-surface").addEventListener("click", () => showPanel(null));
  for (const name of ["works", "output"] as const) {
    find(`[data-panel-toggle="${name}"]`).addEventListener("click", () =>
      showPanel(panel === name ? null : name)
    );
  }
  control("output").addEventListener("click", () => {
    if (output.isOpen) output.close();
    else openOutput();
  });
  control("start").addEventListener("click", () => {
    if (selected === null) return;
    if (runTemplate === null) {
      warning = "作品を動かす場所が設定されていません";
      render();
      return;
    }
    // 窓を開けるのは操作の中だけなので、確認の答えを待たずに開く (それまでは黒)。
    if (!output.isOpen) openOutput();
    void performance.start(selected.id);
  });
  part("find").addEventListener("submit", (event) => {
    event.preventDefault();
    const id = readWorkReference(
      find<HTMLInputElement>("#cast-work").value,
      web
    );
    if (id === null) {
      setText(
        part("select-error"),
        "p5stage の作品ページの URL か、作品の ID を入れてください"
      );
      return;
    }
    void select(id);
  });

  // 操作画面を離れると作品も止まる。出力窓だけを残さない。
  window.addEventListener("pagehide", () => output.close());
  window.addEventListener("beforeunload", (event) => {
    if (performance.state.playing !== null) event.preventDefault();
  });

  void showSession();
  void showStage();
  render();

  /** 誰として使っているかと、自分の作品。 */
  async function showSession(): Promise<void> {
    const status = find("#cast-session");
    const askLogin = (message: string) => {
      const link = document.createElement("a");
      link.href = root.dataset.loginHref ?? "";
      link.textContent = "ログイン";
      status.replaceChildren(`${message} `, link);
      setText(part("works-note"), "");
    };
    try {
      const response = await fetch(new URL("/api/auth/session", web), {
        credentials: "include",
      });
      if (!response.ok) throw new Error(String(response.status));
      const { user } = (await response.json()) as {
        user: { login: string } | null;
      };
      if (user === null) {
        askLogin("cast を使うには、p5stage にログインしてください。");
        return;
      }
      status.textContent = `${user.login} としてログインしています。`;
    } catch {
      askLogin("ログインの状態を確かめられませんでした。");
      return;
    }

    const works = await api.ownWorks();
    if (!works.ok) {
      setText(part("works-note"), works.refusal.message);
      return;
    }
    part("works").replaceChildren(
      ...works.value.map(({ id, title, visibility }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = title;
        if (visibility === "unlisted") {
          const mark = document.createElement("small");
          mark.textContent = "限定公開";
          button.appendChild(mark);
        }
        button.addEventListener("click", () => void select(id));
        const item = document.createElement("li");
        item.appendChild(button);
        return item;
      })
    );
    setText(
      part("works-note"),
      works.value.length === 0 ? "保存した作品がまだありません。" : ""
    );
  }

  /** 本体から開いたステージ。閲覧してよいかは本体の API が確かめる。 */
  async function showStage(): Promise<void> {
    const status = root.querySelector<HTMLElement>("#cast-stage");
    if (status === null) return;
    const missing = "指定したステージが見つかりません。";
    const id = status.dataset.stage ?? "";
    if (!/^[a-f0-9-]{36}$/.test(id)) {
      status.textContent = missing;
      return;
    }
    try {
      const response = await fetch(
        new URL(`/api/stages/${encodeURIComponent(id)}`, web),
        { credentials: "include", redirect: "error" }
      );
      if (response.status === 403) {
        // 段階を戻した後の要求 (#1203)。「見つからない」と取り違えない言葉で知らせる。
        const refusal = (await response.json()) as { message?: string };
        status.textContent =
          refusal.message ?? "ステージを確認できませんでした。";
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const stage = (await response.json()) as Stage;
      status.textContent = `${stage.name} · 版 ${stage.version} · 出力 ${stage.scene.projectors.length} 台`;
    } catch {
      status.textContent = missing;
    }
  }
}
