/** Cast の操作画面のつなぎ込み (#1213)。骨格は `components/cast/CastConsole.astro`。 */

import {
  castRunOrigin,
  type OutputLayout,
  type ReceiverState,
  type SketchOriginTemplate,
} from "@p5stage/shared";

import type { Stage } from "../../lib/stages/model";
import { CastApi, readWorkReference, type CastWork } from "./cast-api";
import { MainWindow, VIRTUAL_CANVAS } from "./main-window";
import { MappingEditor } from "./mapping";
import { MappingPanel } from "./mapping-panel";
import { OutputWindow } from "./output-window";
import { Performance } from "./performance";
import { castShortcut, mappingNudge } from "./shortcut";

const PANELS = ["works", "output", "mapping"] as const;
type Panel = (typeof PANELS)[number];

const PANEL_TITLES: Record<Panel, string> = {
  works: "作品",
  output: "出力",
  mapping: "マッピング",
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
  /** 映している作品の、使い捨てのオリジン。 */
  let runOrigin: string | null = null;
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
  // ステージを開かなければ、仮想キャンバスと同じ大きさの出力が 1 つ。
  const editor = new MappingEditor(VIRTUAL_CANVAS, [VIRTUAL_CANVAS], () => {
    syncOutputs();
    mapping.render();
  });
  const mapping = new MappingPanel(root, editor);
  /** 出力窓。設定の出力 (ステージのプロジェクタ) と同じ並び。 */
  const outputs: OutputWindow[] = [];
  const openOutputs = () => outputs.filter((output) => output.isOpen);

  /** 出力窓の数と映す並びを、設定に合わせる。 */
  function syncOutputs(): void {
    const { length } = editor.mapping.outputs;
    for (const output of outputs.splice(length)) output.close();
    for (let index = 0; index < length; index += 1) {
      const layout = editor.layout(index);
      const output = outputs[index];
      if (output !== undefined) output.arrange(layout);
      else outputs.push(createOutput(layout));
    }
  }

  function createOutput(layout: OutputLayout): OutputWindow {
    const output = new OutputWindow(layout, {
      onChange: () => render(),
      onClosedByPhase: () => {
        warning = "この環境では Cast を使えないため、出力窓を閉じました";
        render();
      },
      onKeydown: (event) => onKeydown(event),
    });
    output.show(runOrigin);
    output.black(performance.state.black);
    return output;
  }

  function showOn(next: string | null): void {
    runOrigin = next;
    for (const output of outputs) output.show(next);
    mapping.show(next);
  }

  const performance = new Performance(
    (id, signal) => api.perform(id, signal),
    {
      show(program) {
        if (runTemplate === null) return;
        rendered = false;
        stalled = false;
        // 前の作品の知らせを残さない。出力窓を開けなかった知らせは、開くまで残す。
        if (openOutputs().length > 0) warning = "";
        // 読み込むたびに使い捨てのオリジンを替える。前の作品が止まらなくなっていても道連れに
        // ならず、前の作品が置いたデータも読めない (ADR 0081 決定 5)。
        const next = castRunOrigin(runTemplate);
        main.load(program, next);
        showOn(next);
      },
      black(on) {
        for (const output of outputs) output.black(on);
      },
      end() {
        showOn(null);
        for (const output of outputs) {
          output.black(false);
          output.close();
        }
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
    return openOutputs().length > 0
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
    control("end").disabled =
      playing === null && starting === null && openOutputs().length === 0;

    root.dataset.panel = panel ?? "";
    part("surface").hidden = panel === null;
    if (panel !== null) part("surface-title").textContent = PANEL_TITLES[panel];
    for (const name of PANELS) {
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

    const count = `${openOutputs().length}/${outputs.length}`;
    part("output-count").textContent = count;
    find('[data-panel-toggle="output"]').setAttribute(
      "aria-label",
      `出力 ${count}`
    );
    renderOutputs();
  }

  function renderOutputs(): void {
    const list = part("outputs");
    const row = find<HTMLTemplateElement>('[data-part="output-row"]').content;
    while (list.children.length > outputs.length) {
      list.lastElementChild!.remove();
    }
    while (list.children.length < outputs.length) {
      const index = list.children.length;
      list.appendChild(document.importNode(row, true));
      list
        .lastElementChild!.querySelector('[data-control="output"]')!
        .addEventListener("click", () => {
          if (outputs[index]?.isOpen) outputs[index].close();
          else openOutput(index);
        });
    }
    outputs.forEach((output, index) => {
      const item = list.children[index]!;
      const { width, height } = editor.mapping.outputs[index]!.size;
      const name = `出力 ${index + 1}`;
      const action = output.isOpen ? "閉じる" : "開く";
      item.querySelector('[data-part="output-name"]')!.textContent = name;
      item.querySelector('[data-part="output-size"]')!.textContent =
        `${width}×${height}`;
      const button = item.querySelector('[data-control="output"]')!;
      button.textContent = action;
      button.setAttribute("aria-label", `${name}を${action}`);
      setText(
        item.querySelector<HTMLElement>('[data-part="output-state"]')!,
        !output.isOpen
          ? "開いていません"
          : output.receiverState === null
            ? "開いています"
            : RECEIVER_LABELS[output.receiverState]
      );
    });
  }

  function openOutput(index: number): void {
    warning = outputs[index]?.open()
      ? ""
      : "出力窓を開けませんでした。ブラウザのポップアップの設定で、このサイトを許可してください";
    render();
  }

  function showPanel(next: Panel | null): void {
    const inside = part("surface").contains(document.activeElement);
    const opener = panel;
    panel = next;
    mapping.toggle(next === "mapping");
    render();
    if (next === null && inside && opener !== null) {
      find(`[data-panel-toggle="${opener}"]`).focus();
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    const nudge = panel === "mapping" ? mappingNudge(event) : null;
    if (nudge !== null) {
      // 点だけは、押しっぱなしで動かし続けられる。
      event.preventDefault();
      editor.nudge(nudge);
      return;
    }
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
  for (const name of PANELS) {
    find(`[data-panel-toggle="${name}"]`).addEventListener("click", () =>
      showPanel(panel === name ? null : name)
    );
  }
  control("start").addEventListener("click", () => {
    if (selected === null) return;
    if (runTemplate === null) {
      warning = "作品を動かす場所が設定されていません";
      render();
      return;
    }
    // 窓を開けるのは操作の中だけなので、確認の答えを待たずに開く (それまでは黒)。
    if (openOutputs().length === 0) openOutput(0);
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
  window.addEventListener("pagehide", () => {
    for (const output of outputs) output.close();
  });
  window.addEventListener("beforeunload", (event) => {
    if (performance.state.playing !== null) event.preventDefault();
  });

  syncOutputs();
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
      if (response.status === 403 || response.status === 409) {
        // 段階を戻した後の要求 (#1203) と、Beta の機能を使ったステージ (#1237)。「見つからない」と取り違えない言葉で知らせる。
        const refusal = (await response.json()) as { message?: string };
        status.textContent =
          refusal.message ?? "ステージを確認できませんでした。";
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const stage = (await response.json()) as Stage;
      // 出力はプロジェクタと同じ並び (ADR 0151 の追記)。
      editor.setOutputs(
        stage.scene.projectors.map(({ width, height }) => ({ width, height }))
      );
      render();
      status.textContent = `${stage.name} · 版 ${stage.version} · 出力 ${stage.scene.projectors.length} 台`;
    } catch {
      status.textContent = missing;
    }
  }
}
