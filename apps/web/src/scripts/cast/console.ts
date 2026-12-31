/** Cast の操作画面のつなぎ込み (#1213)。骨格は `components/cast/CastConsole.astro`。 */

import {
  CAST_PATTERNS,
  disposableOrigin,
  type CastFitMode,
  type CastTest,
  type FixedCanvasSetting,
  type OutputLayout,
  type ReceiverState,
  type SketchOriginTemplate,
} from "@p5stage/shared";

import { castMessages } from "../../lib/i18n/cast";
import { REVISION_PATH } from "../../lib/site/revision-check";
import { stageNames } from "../../lib/i18n/stage-names";
import { outputsOf, type Stage } from "../../lib/stages/model";
import { NOTICE_INTERVAL_MS } from "../../lib/stages/performance-notice";
import { apiMessage, pageLocale } from "../ui/page-locale";
import { LiveClient, type LiveState } from "../sketch/live-client";
import { watchRevision } from "../ui/revision-watch";
import type {
  CastCollection,
  CastProgram,
  RehearsalInput,
  ShowingChange,
} from "../../lib/cast/collection";
import {
  API_TIMEOUT_MS,
  CastApi,
  readWorkReference,
  type Answer,
  type CastWork,
} from "./cast-api";
import { readCue, type Cue } from "./cue";
import {
  outputChecks,
  performanceChecks,
  type Check,
} from "./environment-check";
import { KeyRelay } from "./key-relay";
import { MainWindow, VIRTUAL_CANVAS } from "./main-window";
import { MappingEditor } from "./mapping";
import { MappingPanel } from "./mapping-panel";
import { MappingSaves } from "./mapping-saves";
import { OutputWindow } from "./output-window";
import { Performance } from "./performance";
import { Playlist } from "./playlist";
import { latestRehearsal, rehearsalDetail, rehearsalMark } from "./rehearsal";
import { StageNotice } from "./stage-notice";
import { soloLabel } from "./surface-list";
import { SurfacePanel } from "./surface-panel";
import { castShortcut, mappingHistory, mappingNudge } from "./shortcut";

const t = castMessages(pageLocale());
const names = stageNames(pageLocale());

const PANELS = ["works", "mapping", "output", "check"] as const;
/** 選んだ幕間の演出を覚える所。このブラウザの中だけで、ステージには入れない。 */
const CUE_KEY = "p5stage:cast-cue";

/** 映している作品を、まだ映してよいか確かめる間隔 (#1443)。 */
const VERIFY_INTERVAL_MS = 60_000;

type Panel = (typeof PANELS)[number];

const PANEL_TITLES: Record<Panel, string> = {
  works: t.works,
  mapping: t.mapping,
  output: t.output,
  check: t.check,
};
/** 幕間の演出の、選ぶ欄に出る名前。 */
const optionText = (select: HTMLSelectElement): string =>
  select.selectedOptions[0]?.textContent ?? "";

const RECEIVER_LABELS: Record<ReceiverState, string> = {
  waiting: t.waiting,
  showing: t.projecting,
  blocked: t.blocked,
  failed: t.failed,
};

export function setUpConsole(root: HTMLElement): void {
  const find = <T = HTMLElement>(selector: string): T => {
    const found = root.querySelector(selector) as T | null;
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
  /** 選び直した作品の答えを待っている。待つ間に押しても、前に選んだ作品では差し替えない。 */
  let selecting: symbol | null = null;
  /** 開いたコレクション (#1437) と、その作品。 */
  const collection = root.dataset.collection ?? null;
  let playlist: Playlist | null = null;
  let programs: CastCollection | null = null;
  /** 送っている途中の、映し方の変更の数。 */
  let choosing = 0;
  /** 次の作品と一緒に替える、マッピングと合わせ方 (#1439)。 */
  let applyShowing: () => void = () => undefined;
  /** 選んでいる作品が、コレクションの演目から選んだものか。 */
  let selectedFrom: string | null = null;
  let rendered = false;
  /** 映している作品の、使い捨てのオリジン。 */
  let runOrigin: string | null = null;
  /** 次の作品のために用意したオリジン。 */
  let nextOrigin: string | null = null;
  /** 主の窓・出力窓で気付いたこと。 */
  let stalled = false;
  let warning = "";
  /** 出力を見分ける番号を映しているか。 */
  let marked = false;
  /** 会場の模型に映した様子を見せているか (#1441)。出力窓は開かなくてよい。 */
  let simulating = root.hasAttribute("data-simulate");
  /** ログインせずに、会場の模型に映した様子を見るだけか (#1114)。 */
  const visiting = () => root.hasAttribute("data-visitor");
  /** 映している作品が指定して、上演では効かなかったもの。 */
  const fixed = new Set<FixedCanvasSetting>();
  /** 通信が切れると、映している作品が続けられないかもしれないもの (#835)。 */
  const externalHosts = new Set<string>();
  let missingAssets = 0;
  /** 自分の作品の保存を、映像に届けるか (#1422)。 */
  let following = true;
  let follower: { readonly id: string; readonly client: LiveClient } | null =
    null;
  let followState: LiveState = "off";
  /** 映している作品を開いている自分のエディタのタブが、どれも隠れている (#873)。 */
  let editorHidden = false;
  let cue: Cue | null = null;
  let tryingCue = false;
  /** 開いたステージが公開か。 */
  let openStage = false;
  /**
   * ステージと、そこに保存してある形を読んでいる途中か。はじめの形を動かすと、保存してある形を
   * 開けなくなり、別のマッピングが増えるので、読み終えるまで触れない (#1557)。
   */
  let opening = root.querySelector("#cast-stage") !== null;

  const patterns = find<HTMLSelectElement>('[data-control="pattern"]');
  const lines = find<HTMLInputElement>('[data-control="lines"]');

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
    onCanvasFixed: (setting) => {
      fixed.add(setting);
      render();
    },
    onExternalHost: (host) => {
      externalHosts.add(host);
      render();
    },
    onAssetsMissing: (count) => {
      missingAssets = count;
      render();
    },
  });
  const keys = new KeyRelay((phase, key) => main.sendKey(phase, key));
  // ステージを開かなければ、仮想キャンバスと同じ大きさの出力が 1 つ。
  const editor = new MappingEditor(VIRTUAL_CANVAS, [VIRTUAL_CANVAS], () => {
    void loadVenue();
    syncOutputs();
    mapping.render();
    saves.changed();
    renderOutputs();
    renderTesting();
  });
  const mapping = new SurfacePanel(
    root,
    editor,
    new MappingPanel(root, editor)
  );
  const saves = new MappingSaves(root, api, editor, () => render());
  /** 出力窓。設定の出力 (ステージの機器) と同じ並び。 */
  const outputs: OutputWindow[] = [];
  /** ステージで付けた機器の名前。ステージを開いていなければ空。 */
  let outputNames: string[] = [];
  /** 開いたステージのうち、模型をまだ読み始めていないもの。 */
  let unread: Stage | null = null;
  const openOutputs = () => outputs.filter((output) => output.isOpen);

  /** 出力窓の数と映す並びを、設定に合わせる。 */
  function syncOutputs(): void {
    const { length } = editor.mapping.outputs;
    for (const output of outputs.splice(length)) output.close();
    for (let index = 0; index < length; index += 1) {
      const layout = editor.layout(index);
      const output = outputs[index];
      const mesh = editor.venue?.mesh ?? null;
      if (output !== undefined) output.arrange(layout, mesh);
      else outputs.push(createOutput(layout));
    }
  }

  /** 会場を見せるか、面ごとの配置があれば、模型を読む。読めなければ、出力は黒のまま。 */
  async function loadVenue(): Promise<void> {
    const needed =
      simulating ||
      performance.state.playing === null ||
      editor.mapping.placements !== undefined;
    if (unread === null || !needed) return;
    const stage = unread;
    const { id, scene } = stage;
    unread = null;
    try {
      const venue = await import("../../components/stages/venue-mesh");
      editor.setVenue(
        await venue.loadVenue(scene, async (hash) => {
          const response = await fetch(
            new URL(`/api/stages/${encodeURIComponent(id)}/${hash}`, web),
            { credentials: "include", redirect: "error" }
          );
          if (!response.ok) throw new Error(String(response.status));
          return new Uint8Array(await response.arrayBuffer());
        })
      );
    } catch {
      // 次に設定を変えたときに、もう一度読む。
      unread = stage;
      warning = t.venueUnread;
      render();
    }
  }

  function createOutput(layout: OutputLayout): OutputWindow {
    const output = new OutputWindow(layout, {
      onChange: () => render(),
      onClosedByPhase: () => {
        warning = t.closedByPhase;
        render();
      },
      onKeydown: (event) => onKeydown(event),
      onKeyup: (event) => keys.up(event),
      onBlur: () => keys.release(),
    });
    output.show(runOrigin);
    output.black(performance.state.black);
    output.mark(marked ? outputs.length + 1 : null);
    output.cue(shownCue());
    return output;
  }

  function forgetFindings(): void {
    fixed.clear();
    externalHosts.clear();
    missingAssets = 0;
  }

  /** 映すオリジンを替える。作品が無くても、テストパターンを映す間は受け側を動かす (#1453)。 */
  function showOn(next: string | null): void {
    runOrigin =
      next ??
      (editor.test.pattern !== undefined && runTemplate !== null
        ? disposableOrigin(runTemplate)
        : null);
    for (const output of outputs) output.show(runOrigin);
    mapping.show(runOrigin, next !== null);
  }

  /** 確認のための柄と枠線を替える。 */
  function showTest(test: CastTest): void {
    editor.setTest(test);
    const needed = test.pattern !== undefined;
    if (performance.state.playing === null && needed !== (runOrigin !== null))
      showOn(null);
    render();
  }

  const performance = new Performance(
    (id, signal, from) => api.perform(id, signal, from),
    {
      async prepare(program, signal, from) {
        if (runTemplate === null) {
          return { kind: "work", message: t.noRunOrigin };
        }
        // 読み込むたびに使い捨てのオリジンを替える。前の作品が止まらなくなっていても道連れに
        // ならず、前の作品が置いたデータも読めない (ADR 0081 決定 5)。
        nextOrigin = disposableOrigin(runTemplate);
        const showing = await prepareShowing(program.work.id, from, signal);
        if (!showing.ok) return showing.refusal;
        applyShowing = showing.value;
        return (await main.prepare(program, nextOrigin, signal))
          ? null
          : { kind: "offline", message: t.notConnected };
      },
      show(program) {
        keys.release();
        rendered = false;
        stalled = false;
        forgetFindings();
        // 前の作品の知らせを残さない。出力窓を開けなかった知らせは、開くまで残す。
        if (openOutputs().length > 0) warning = "";
        applyShowing();
        main.start(program);
        showOn(nextOrigin);
      },
      update(program) {
        // 応えない作品には届かない。まっさらな実行環境から始め直す。
        if (stalled) return false;
        keys.release();
        forgetFindings();
        if (openOutputs().length > 0) warning = "";
        main.update(program);
        return true;
      },
      black(on) {
        for (const output of outputs) output.black(on);
      },
      clear() {
        keys.release();
        stalled = false;
        forgetFindings();
        showOn(null);
        main.clear();
      },
      end() {
        editor.setTest({});
        this.clear();
        for (const output of outputs) {
          output.black(false);
          output.close();
        }
      },
    },
    () => {
      syncFollower();
      render();
    }
  );

  /** 映している間に公開をやめた・取り下げた作品を止め、並びがあれば次へ進む (#1443)。 */
  async function verifyShowing(): Promise<void> {
    const { from } = performance.state;
    const stopped = await performance.verify((id, from) =>
      api.select(id, from)
    );
    if (stopped === null) return;
    const said = t.stoppedWork(stopped.title);
    warning = said;
    render();
    if (from === null || playlist === null) return;
    await playlist.step(1);
    // 次の作品が映ると、前の作品の知らせは消える。止めたことは、その次まで残す。
    warning = said;
    render();
  }
  setInterval(() => void verifyShowing(), VERIFY_INTERVAL_MS);

  /** 公開のステージで上演していることを、ステージのページに出す (#1508)。 */
  const notice = new StageNotice(
    (stage, next) => api.notePerformance(stage, next),
    (message) => {
      setText(part("stage-notice-refusal"), message);
      render();
    }
  );
  setInterval(() => notice.beat(), NOTICE_INTERVAL_MS);

  function renderNotice(): void {
    const { playing } = performance.state;
    const { stageId, opened } = saves;
    part("stage-notice").hidden = !openStage || stageId === null || visiting();
    find<HTMLInputElement>('[data-control="stage-notice"]').checked = notice.on;
    notice.set(
      stageId !== null && playing !== null && openOutputs().length > 0
        ? { stage: stageId, work: playing.id, mapping: opened?.id ?? null }
        : null
    );
  }

  /** 作品に決めた映し方に替える用意をする。`value` を呼ぶと替わる。 */
  async function prepareShowing(
    id: string,
    from: string | null,
    signal?: AbortSignal
  ): Promise<Answer<() => void>> {
    const work =
      from === null ? undefined : programs?.works.find((one) => one.id === id);
    // 別のステージで開いているなら、そのコレクションのマッピングは使えない。
    const chosen =
      programs?.stageId === saves.stageId ? (work?.mapping?.id ?? null) : null;
    const mapping = await saves.prepare(chosen, signal);
    if (!mapping.ok) return mapping;
    return {
      ok: true,
      value: () => {
        editor.overrideFit(work?.fit ?? null);
        mapping.value();
      },
    };
  }

  /** いま出力に出す演出。無ければ null。 */
  const shownCue = () => (editorHidden || tryingCue ? cue : null);

  /** 映しているのが自分の作品なら、保存の知らせにつなぐ。 */
  function syncFollower(): void {
    const { playing, revision, from } = performance.state;
    // コレクションから映しているのは出された版なので、その後の保存では変えない (#1437)。
    const own = playing?.own === true && from === null;
    const id = following && own ? playing.id : null;
    if (id === (follower?.id ?? null)) return;
    follower?.client.dispose();
    follower = null;
    if (id === null) return;
    const client = new LiveClient({
      sketchId: id,
      url: api.followUrl(id),
      revision,
      applyRevision: () => performance.refresh(),
      onState: (state) => {
        followState = state;
        render();
      },
      onEditor: (hidden) => {
        editorHidden = hidden;
        render();
      },
    });
    follower = { id, client };
  }

  function stateLabel(): string {
    const { playing, starting } = performance.state;
    if (starting !== null) return t.checking;
    if (playing === null) return t.idle;
    if (!rendered) return t.loadingWork;
    if (openOutputs().length > 0) return t.projecting;
    return simulating ? t.simulating : t.needsWindow;
  }

  /** 確認のために、保存されない映し方をしている間の知らせ。 */
  function renderTesting(): void {
    const { pattern, marks } = editor.test;
    patterns.value = pattern ?? "";
    lines.checked = marks === true;
    setText(
      part("testing"),
      [
        pattern === undefined ? "" : t.showingPattern(optionText(patterns)),
        marks ? t.showingLines : "",
        editor.solo === null
          ? ""
          : t.showingSolo(
              soloLabel(editor.venue, editor.surface!, editor.solo)
            ),
      ]
        .filter(Boolean)
        .join(" · ")
    );
  }

  function render(): void {
    const { playing, starting, black, refusal, from } = performance.state;

    part("title").textContent = playing?.title ?? t.chooseWork;
    part("author").textContent = playing?.author ?? "";
    setText(part("state"), stateLabel());
    // 次に開いた窓が、試していた演出から始まらないようにする。
    if (openOutputs().length === 0) tryingCue = false;
    for (const output of outputs) output.cue(shownCue());
    setText(part("cue"), editorHidden && cue !== null ? t.editorHidden : "");
    control("try-cue").disabled = cue === null || openOutputs().length === 0;
    control("try-cue").textContent = tryingCue ? t.endCue : t.tryCue;
    setText(part("offline"), navigator.onLine ? "" : t.disconnected);
    setText(part("warning"), stalled ? t.stalled : warning);
    setText(
      part("refusal"),
      refusal === null
        ? ""
        : playing === null
          ? refusal.message
          : t.keepsPlaying(refusal.message)
    );

    root.toggleAttribute("data-black", black);
    part("cover").hidden = !black;
    part("black").hidden = !black;
    part("blackout-label").textContent = black ? t.lightUp : t.blackout;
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
    control("start").textContent = playing === null ? t.start : t.replace;
    control("start").disabled = starting !== null || selecting !== null;
    for (const tools of root.querySelectorAll<HTMLElement>("[data-fits]"))
      tools.inert = opening;

    part("follow").hidden = !(
      (selected?.own && selectedFrom === null) ||
      (playing?.own && from === null)
    );
    renderPlaylist();
    renderShowing();
    renderNotice();
    setText(
      part("follow-state"),
      follower === null || followState === "live"
        ? ""
        : followState === "connecting"
          ? t.followConnecting
          : t.followOff
    );

    const count = `${openOutputs().length}/${outputs.length}`;
    part("output-count").textContent = count;
    const simulation = root.querySelector<HTMLInputElement>(
      '[data-control="simulate"]'
    );
    if (simulation !== null) simulation.checked = simulating;
    renderTesting();
    const warnings = renderOutputs();
    part("output-warnings").textContent = `!${warnings}`;
    part("output-warnings").hidden = warnings === 0;
    find('[data-panel-toggle="output"]').setAttribute(
      "aria-label",
      t.outputCount(count)
    );
    find('[data-panel-toggle="check"]').setAttribute(
      "aria-label",
      warnings === 0 ? t.check : `${t.check} · ${t.warnings(warnings)}`
    );
  }

  /** 前へ・再生・次へと、演目の一覧。コレクションを開いていなければ、どれも無い。 */
  function renderPlaylist(): void {
    if (playlist === null) return;
    const { playing, from } = performance.state;
    const running = playlist.state === "running";
    const { length } = playlist.works;
    part("position").textContent =
      `${playlist.index < 0 ? "–" : playlist.index + 1}/${length}`;
    control("play").setAttribute("aria-label", running ? t.pause : t.play);
    control("play").title = t.withSpace(running ? t.pause : t.play);
    part("play-icon").hidden = running;
    part("pause-icon").hidden = !running;
    control("play").disabled = !playlist.playable;
    for (const name of ["previous", "next"])
      control(name).disabled = playing === null || !playlist.playable;
    [...part("programs").children].forEach((row, index) => {
      const work = programs?.works[index];
      const note = row.querySelector("small");
      if (work && note) setText(note, programNote(work));
      if (from !== null && playlist?.works[index]?.id === playing?.id)
        row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
    const works = rehearsing() ? (programs?.works ?? []) : [];
    const checked = works.filter(
      (work) =>
        work.performable &&
        !work.mappingLost &&
        latestRehearsal(work, saves.baseId)?.changed.length === 0
    );
    setText(
      part("checked-count"),
      works.length === 0 ? "" : t.checkedCount(checked.length, works.length)
    );
  }

  /** 主催が、コレクションのステージを開いているか。映し方を選べ、確かめた記録が見える。 */
  function rehearsing(): boolean {
    return (
      programs?.host === true &&
      programs.stageId !== null &&
      programs.stageId === saves.stageId
    );
  }

  /** 演目の行の右側。使えない理由があれば、確かめた記録より先に出す。 */
  function programNote(work: CastProgram): string {
    if (!work.performable) return t.notPerformable;
    if (work.mappingLost) return t.mappingLost;
    return [
      rehearsing()
        ? rehearsalMark(latestRehearsal(work, saves.baseId), t)
        : null,
      work.mapping?.name,
      t.seconds(work.seconds),
    ]
      .filter(Boolean)
      .join(" · ");
  }

  /** 選んでいる演目の映し方の欄。主催が、コレクションのステージを開いているときだけ。 */
  function renderShowing(): void {
    if (collection === null) return;
    const work = programs?.works.find(({ id }) => id === selected?.id);
    const shown = work !== undefined && selectedFrom !== null && rehearsing();
    part("showing").hidden = !shown;
    if (!shown) return;
    const list = find<HTMLSelectElement>('[data-control="work-mapping"]');
    const { mapping } = work;
    const known = new Map(
      [...saves.choices, ...(mapping ? [mapping] : [])].map((one) => [
        one.id,
        saves.choices.some(({ id }) => id === one.id)
          ? one.name
          : t.mappingBy(one.name, one.owner),
      ])
    );
    const options = [["", t.openedMapping] as const, ...known];
    const key = JSON.stringify(options);
    // 開いている途中の選択肢を作り直さない。
    if (list.dataset.key !== key) {
      list.replaceChildren(
        ...options.map(([value, text]) => new Option(text, value))
      );
      list.dataset.key = key;
    }
    list.value = mapping?.id ?? "";
    find<HTMLSelectElement>('[data-control="work-fit"]').value = work.fit ?? "";
    const latest = latestRehearsal(work, saves.baseId);
    const shownWork = shownNow();
    setText(part("rehearsal"), rehearsalDetail(latest, t, pageLocale()));
    // 同じ所で確かめたまま何も変わっていなければ、もう一度は要らない。
    control("mark-checked").hidden =
      shownWork === null ||
      (latest?.place === shownWork.place &&
        latest.changed.length === 0 &&
        !latest.adjusted);
    setText(
      part("check-hint"),
      shownWork !== null
        ? ""
        : saves.dirty && performance.state.playing?.id === work.id
          ? t.checkNeedsSave
          : t.checkNeedsShowing
    );
  }

  /** 選んでいる演目が絵になって映っていれば、確かめたと残す内容。映っていなければ null。 */
  function shownNow(): RehearsalInput | null {
    const { playing, revision, from } = performance.state;
    const work = programs?.works.find(({ id }) => id === selected?.id);
    const place =
      openOutputs().length > 0 ? "output" : simulating ? "simulated" : null;
    const { stageVersion, opened } = saves;
    if (
      work === undefined ||
      from === null ||
      playing?.id !== work.id ||
      revision === null ||
      place === null ||
      stageVersion === null ||
      !rendered ||
      stalled ||
      // 変えている途中の映し方は、まだ映っていない。
      choosing > 0 ||
      // 保存していない調整で映したものは、次に同じ形では映らない。
      saves.dirty
    )
      return null;
    return {
      work: work.id,
      place,
      revision,
      stageVersion,
      mapping: opened && { id: opened.id, revision: opened.revision },
      fit: work.fit,
    };
  }

  /** 環境チェックの行を書き、警告の数を返す。 */
  function renderChecks(list: Element, checks: readonly Check[]): number {
    // 毎秒届く値で、変わらない行まで作り直さない。
    while (list.children.length > checks.length)
      list.lastElementChild!.remove();
    checks.forEach(({ level, text }, index) => {
      const row = (list.children[index] ??
        list.appendChild(document.createElement("li"))) as HTMLElement;
      if (row.dataset.level !== level) row.dataset.level = level;
      if (row.textContent !== text) row.textContent = text;
    });
    return checks.filter(({ level }) => level === "warn").length;
  }

  /** 出力の一覧と環境チェックを書き、警告の数を返す。 */
  function renderOutputs(): number {
    const { fit } = editor;
    const { canvas } = editor.mapping;
    const warnings = renderChecks(
      part("checks"),
      performanceChecks(
        {
          userAgent: navigator.userAgent,
          content:
            outputs.find(({ metrics }) => metrics !== null)?.metrics?.content ??
            null,
          canvas,
          fit,
          fixed,
          externalHosts,
          missingAssets,
        },
        t
      )
    );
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
      list
        .lastElementChild!.querySelector('[data-control="select-output"]')!
        .addEventListener("click", () => editor.selectOutput(index));
    }
    const found: Check[] = [];
    outputs.forEach((output, index) => {
      const item = list.children[index]!;
      // 投影面に配る形では、選んだ出力の補正とマスクが下に出る。
      const chosen = editor.onSurfaces && index === editor.selection.output;
      item.toggleAttribute("data-selected", chosen);
      const select = item.querySelector<HTMLButtonElement>(
        '[data-control="select-output"]'
      )!;
      select.disabled = !editor.onSurfaces;
      select.setAttribute("aria-pressed", String(chosen));
      const { size } = editor.mapping.outputs[index]!;
      const name = t.outputName(index + 1);
      item.querySelector('[data-part="output-name"]')!.textContent = name;
      item.querySelector('[data-part="output-size"]')!.textContent = [
        outputNames[index],
        `${size.width}×${size.height}`,
      ]
        .filter(Boolean)
        .join(" · ");
      const button = item.querySelector('[data-control="output"]')!;
      button.textContent = output.isOpen ? t.close : t.open;
      button.setAttribute(
        "aria-label",
        output.isOpen ? t.closeOutput(name) : t.openOutput(name)
      );
      setText(
        item.querySelector<HTMLElement>('[data-part="output-state"]')!,
        !output.isOpen
          ? t.notOpen
          : output.receiverState === null
            ? t.opened
            : RECEIVER_LABELS[output.receiverState]
      );
      for (const check of outputChecks(size, output.view, output.metrics, t))
        found.push({ ...check, text: `${name}: ${check.text}` });
    });
    return warnings + renderChecks(part("output-checks"), found);
  }

  function openOutput(index: number): void {
    // 通信が切れていると、開いた窓にはブラウザのエラーが出る。
    warning = !navigator.onLine
      ? t.outputNeedsConnection
      : outputs[index]?.open()
        ? ""
        : t.popupBlocked;
    render();
  }

  function showPanel(next: Panel | null): void {
    const inside = part("surface").contains(document.activeElement);
    const opener = panel;
    panel = next;
    mapping.open(next === "mapping" || next === "output" ? next : null);
    if (next === "works" && collection !== null)
      void refreshPrograms(collection);
    render();
    if (next === null && inside && opener !== null) {
      find(`[data-panel-toggle="${opener}"]`).focus();
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    const editing = mapping.editing && !opening;
    const nudge = editing ? mappingNudge(event) : null;
    if (nudge !== null) {
      // 点だけは、押しっぱなしで動かし続けられる。
      event.preventDefault();
      mapping.nudge(nudge);
      return;
    }
    const history = editing ? mappingHistory(event) : null;
    if (history !== null) {
      event.preventDefault();
      editor[history]();
      return;
    }
    const action = castShortcut(event);
    if (action === null) {
      keys.down(event);
      return;
    }
    const playing = action !== "blackout" && action !== "close-surface";
    if (playing && playlist === null) return;
    event.preventDefault();
    // 押しっぱなしで点滅させない。
    if (event.repeat) return;
    if (action === "blackout") {
      performance.setBlack(!performance.state.black);
    } else if (action === "close-surface") showPanel(null);
    else control(action).click();
  }

  function showSimulation(on: boolean): void {
    simulating = on;
    void loadVenue();
    mapping.simulate(on);
    render();
  }

  async function select(id: string): Promise<void> {
    setText(part("select-error"), "");
    const mine = Symbol();
    selecting = mine;
    render();
    const answer = await api.select(id);
    // 待つ間に別の作品を選んでいたら、そちらの答えを待つ。
    if (selecting !== mine) return;
    selecting = null;
    if (answer.ok) {
      selected = answer.value;
      selectedFrom = null;
    } else setText(part("select-error"), answer.refusal.message);
    render();
  }

  window.addEventListener("keydown", onKeydown);
  window.addEventListener("keyup", (event) => keys.up(event));
  window.addEventListener("blur", () => {
    keys.release();
    // 作品が `focus()` で奪ったら取り戻す。`inert` は、コードからの移動までは止めない。
    if (part("canvas").contains(document.activeElement))
      setTimeout(() => root.focus());
  });
  control("blackout").addEventListener("click", () =>
    performance.setBlack(!performance.state.black)
  );
  control("end").addEventListener("click", () => {
    warning = "";
    stalled = false;
    playlist?.stop();
    performance.end();
    // 次の上演では、出すかを選び直す。
    notice.turn(false);
    render();
  });
  root
    .querySelector('[data-control="simulate"]')
    ?.addEventListener("change", () => showSimulation(!simulating));
  for (const field of [patterns, lines])
    field.addEventListener("change", () => {
      const pattern = CAST_PATTERNS.find((name) => name === patterns.value);
      showTest({
        ...(pattern && { pattern }),
        ...(lines.checked && { marks: true }),
      });
    });
  find('[data-control="stage-notice"]').addEventListener("change", () => {
    setText(part("stage-notice-refusal"), "");
    notice.turn(!notice.on);
  });
  const mark = find<HTMLInputElement>('[data-control="mark"]');
  mark.addEventListener("change", () => {
    marked = mark.checked;
    outputs.forEach((output, i) => output.mark(marked ? i + 1 : null));
  });
  const cues = find<HTMLSelectElement>('[data-control="cue"]');
  try {
    cue = readCue(localStorage.getItem(CUE_KEY));
  } catch {
    // 覚えられない設定のブラウザ。開いている間だけ選べる。
  }
  cues.value = cue ?? "";
  setText(part("cue-name"), optionText(cues));
  cues.addEventListener("change", () => {
    cue = readCue(cues.value);
    setText(part("cue-name"), optionText(cues));
    if (cue === null) tryingCue = false;
    try {
      localStorage.setItem(CUE_KEY, cues.value);
    } catch {
      // 同上。
    }
    render();
  });
  control("try-cue").addEventListener("click", () => {
    tryingCue = !tryingCue;
    render();
  });
  control("close-surface").addEventListener("click", () => showPanel(null));
  for (const name of PANELS) {
    find(`[data-panel-toggle="${name}"]`).addEventListener("click", () =>
      showPanel(panel === name ? null : name)
    );
  }
  /** 映す用意。窓を開けるのは操作の中だけなので、確認の答えを待たずに開く (それまでは黒)。 */
  function readyToStart(): boolean {
    if (runTemplate === null) {
      warning = t.noRunOrigin;
      render();
      return false;
    }
    if (openOutputs().length === 0 && !simulating) openOutput(0);
    return true;
  }
  control("start").addEventListener("click", () => {
    if (selected === null || !readyToStart()) return;
    if (selectedFrom !== null) void playlist?.jump(selected.id);
    else {
      playlist?.stop();
      void performance.start(selected.id);
    }
  });
  if (collection !== null) {
    control("play").addEventListener("click", () => {
      if (playlist === null) return;
      const { from, starting } = performance.state;
      if (playlist.state === "running") playlist.pause();
      else if (from !== null || starting !== null || readyToStart())
        playlist.play();
    });
    const showing = () => {
      const value = (name: string) =>
        find<HTMLSelectElement>(`[data-control="${name}"]`).value || null;
      return {
        mapping: value("work-mapping"),
        fit: value("work-fit") as CastFitMode | null,
      };
    };
    const chooseFor = (ids: readonly string[]) => {
      const works = Object.fromEntries(ids.map((id) => [id, showing()]));
      void chooseShowings(collection, works);
    };
    for (const name of ["work-mapping", "work-fit"]) {
      find(`[data-control="${name}"]`).addEventListener("change", () => {
        if (selected !== null) chooseFor([selected.id]);
      });
    }
    control("mark-checked").addEventListener("click", () => {
      void markChecked(collection);
    });
    control("use-for-all").addEventListener("click", () =>
      chooseFor(programs?.works.map(({ id }) => id) ?? [])
    );
    control("previous").addEventListener("click", () => {
      void playlist?.step(-1);
    });
    control("next").addEventListener("click", () => {
      void playlist?.step(1);
    });
  }
  find<HTMLInputElement>('[data-control="follow"]').addEventListener(
    "change",
    (event) => {
      following = (event.currentTarget as HTMLInputElement).checked;
      syncFollower();
      render();
    }
  );
  part("find").addEventListener("submit", (event) => {
    event.preventDefault();
    const id = readWorkReference(
      find<HTMLInputElement>("#cast-work").value,
      web
    );
    if (id === null) {
      setText(part("select-error"), t.badReference);
      return;
    }
    void select(id);
  });

  // 操作画面を離れると作品も止まる。出力窓だけを残さない。
  window.addEventListener("pagehide", () => {
    for (const output of outputs) output.close();
    if (notice.shownOn !== null) void api.notePerformance(notice.shownOn, null);
  });
  window.addEventListener("beforeunload", (event) => {
    // 保存できていない形があれば、自動保存が自分で止める。
    if (!visiting() && performance.state.playing !== null)
      event.preventDefault();
  });

  // 通信の様子と新しい版は、操作画面にだけ出す。どちらも上演には手を付けない (#835)。
  for (const change of ["online", "offline"]) {
    window.addEventListener(change, () => render());
  }
  watchRevision(
    import.meta.env.P5STAGE_SHA,
    () => setText(part("update"), t.updated),
    { url: new URL(REVISION_PATH, web).href }
  );

  syncOutputs();
  void showSession();
  void showStage();
  render();

  /** URL で渡されたコレクションと作品を開く。両方あれば、作品はコレクションの中から選ぶ (#1563)。 */
  function openGiven(): void {
    const { work } = root.dataset;
    if (collection !== null) void showCollection(collection, work);
    else if (work !== undefined) void select(work);
  }

  /** 誰として使っているかと、自分の作品。 */
  async function showSession(): Promise<void> {
    const status = find("#cast-session");
    const askLogin = (message: string) => {
      const link = document.createElement("a");
      link.href = root.dataset.loginHref ?? "";
      link.textContent = t.login;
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
        const visitor = simulating;
        askLogin(visitor ? t.visiting : t.needsLogin);
        if (!visitor) return;
        root.toggleAttribute("data-visitor", true);
        // 狭い画面では、模型を先に見せる。操作は上端のバーに出ている。
        if (collection !== null && root.clientWidth < 640) showPanel(null);
        openGiven();
        return;
      }
      status.textContent = t.loggedIn(user.login);
    } catch {
      askLogin(t.loginUnknown);
      return;
    }

    openGiven();
    const works = await api.ownWorks();
    if (!works.ok) {
      setText(part("works-note"), works.refusal.message);
      return;
    }
    part("works").replaceChildren(
      ...works.value.map(({ id, title, visibility }) =>
        workRow(title, visibility === "unlisted" ? t.unlisted : "", () => {
          void select(id);
        })
      )
    );
    setText(part("works-note"), works.value.length === 0 ? t.noWorks : "");
  }

  /** 作品の一覧の 1 行。`choose` が無ければ選べない。 */
  function workRow(
    title: string,
    note: string,
    choose: (() => void) | null
  ): HTMLLIElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = title;
    if (note !== "") {
      const mark = document.createElement("small");
      mark.textContent = note;
      button.appendChild(mark);
    }
    if (choose === null) button.disabled = true;
    else button.addEventListener("click", choose);
    const item = document.createElement("li");
    item.appendChild(button);
    return item;
  }

  /** 本体から開いたコレクション (#1437)。見てよいかは本体の API が確かめる。 */
  async function showCollection(ref: string, first?: string): Promise<void> {
    const answer = await api.collection(ref);
    if (!answer.ok) {
      setText(part("programs-note"), answer.refusal.message);
      return;
    }
    const { title, works } = answer.value;
    part("programs-title").textContent = title;
    showPrograms(ref, answer.value);
    playlist = new Playlist(
      works,
      (id) => performance.start(id, ref),
      () => performance.state.from !== null,
      () => render()
    );
    const cued = works.find(
      ({ id, performable }) => performable && id === first
    );
    if (cued !== undefined) {
      playlist.cue(cued.id);
      // 待つ間に別の作品を選んでいたら、そのままにする。
      if (selected === null && selecting === null) chooseProgram(cued, ref);
    }
    const { chosenFrom } = answer.value;
    setText(
      part("programs-note"),
      works.length === 0
        ? chosenFrom
          ? t.nothingChosen
          : t.noPrograms
        : !playlist.playable
          ? t.nothingPerformable
          : chosenFrom === null
            ? ""
            : t.chosenOf(works.length, chosenFrom)
    );
    part("transport").hidden = false;
    render();
  }

  /** 選んでいる演目を、映して確かめたと残す (#1113)。 */
  async function markChecked(ref: string): Promise<void> {
    const input = shownNow();
    if (input === null) return;
    const answer = await api.recordRehearsal(ref, input);
    if (answer.ok) showPrograms(ref, answer.value);
    setText(part("programs-note"), answer.ok ? "" : answer.refusal.message);
    render();
  }

  /** 主催の一覧を読み直す。確かめた後に変わったものを、画面を開いたままでも知らせる。 */
  async function refreshPrograms(ref: string): Promise<void> {
    if (programs?.host !== true) return;
    const before = programs;
    const answer = await api.collection(ref);
    // 待つ間に、別の操作が新しい一覧を書いた。
    if (!answer.ok || programs !== before) return;
    const next = new Map(answer.value.works.map((work) => [work.id, work]));
    // 映す並びは開いたときのまま。無くなった作品は、映せないものとして残す。
    const works = before.works.map(
      (work) => next.get(work.id) ?? { ...work, performable: false }
    );
    if (JSON.stringify(works) === JSON.stringify(before.works)) return;
    showPrograms(ref, { ...answer.value, works });
    render();
  }

  function chooseProgram(work: CastProgram, ref: string): void {
    setText(part("select-error"), "");
    selected = work;
    selectedFrom = ref;
    selecting = null;
    render();
  }

  /** 演目の一覧を書く。 */
  function showPrograms(ref: string, next: CastCollection): void {
    programs = next;
    part("programs").replaceChildren(
      ...next.works.map((work) =>
        workRow(
          `${work.title} · ${work.author}`,
          programNote(work),
          work.performable ? () => chooseProgram(work, ref) : null
        )
      )
    );
  }

  /** 作品ごとの映し方を変える (#1439)。映している作品なら、すぐ替える。 */
  async function chooseShowings(
    ref: string,
    works: ShowingChange["works"]
  ): Promise<void> {
    choosing += 1;
    render();
    const answer = await api.chooseShowings(ref, works);
    choosing -= 1;
    if (answer.ok) showPrograms(ref, answer.value);
    setText(part("programs-note"), answer.ok ? "" : answer.refusal.message);
    render();
    const { playing, from } = performance.state;
    if (!answer.ok || playing === null || from === null) return;
    if (works[playing.id] === undefined) return;
    const showing = await prepareShowing(playing.id, from);
    // 待つ間に作品が替わっていれば、その作品の映し方になっている。
    if (showing.ok && performance.state.playing === playing) showing.value();
    render();
  }

  /** 本体から開いたステージ。閲覧してよいかは本体の API が確かめる。 */
  async function showStage(): Promise<void> {
    const status = root.querySelector<HTMLElement>("#cast-stage");
    if (status === null) return;
    const missing = t.stageMissing;
    const id = status.dataset.stage ?? "";
    try {
      if (!/^[a-f0-9-]{36}$/.test(id)) {
        status.textContent = missing;
        return;
      }
      const response = await fetch(
        new URL(`/api/stages/${encodeURIComponent(id)}`, web),
        {
          credentials: "include",
          redirect: "error",
          signal: AbortSignal.timeout(API_TIMEOUT_MS),
        }
      );
      if (response.status === 403 || response.status === 409) {
        // 段階を戻した後の要求 (#1203) と、Beta の機能を使ったステージ (#1237)。「見つからない」と取り違えない言葉で知らせる。
        status.textContent =
          apiMessage(await response.json()) ?? t.stageUnknown;
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const stage = (await response.json()) as Stage;
      const targets = outputsOf(stage.scene);
      unread = stage;
      openStage = stage.visibility === "public";
      editor.setOutputs(
        targets.map(({ width, height, code }) => ({ width, height, code }))
      );
      outputNames = targets.map(({ name }) => names.name(name));
      mapping.openStage(stage.scene, outputNames);
      if (simulating) showSimulation(true);
      else void loadVenue();
      render();
      status.textContent = t.stage(stage.name, stage.version, targets.length);
      await saves.start(stage);
    } catch {
      status.textContent = missing;
    } finally {
      opening = false;
      render();
    }
  }
}
