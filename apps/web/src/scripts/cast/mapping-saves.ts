/**
 * マッピングの自動保存と読み込み (#1349・#1495)。何を開いていて、保存していない変更があるかを持ち、
 * パネルの見出し (`MappingHead.astro`) に出す。
 *
 * ステージを開いただけでは作らず、最初に触ったときに作る。開いているマッピングの ID は URL (`mapping`)
 * に出す。他の人のマッピングも ID で開けて、触ると自分の新しいマッピングになる (ADR 0118 決定 6)。
 */

import type { CastMapping } from "@p5stage/shared";

import {
  MAPPING_NAME_MAX_LENGTH,
  type KeptMapping,
  type MappingInput,
  type MappingSummary,
  type StoredMapping,
} from "../../lib/cast/mappings";
import { autosaveMessages } from "../../lib/i18n/autosave";
import { castMessages } from "../../lib/i18n/cast";
import type { Stage } from "../../lib/stages/model";
import { formatDateTime } from "../../lib/time/date-time";
import type { AutoSaver, Collected } from "../autosave/auto-saver";
import { setFieldError } from "../autosave/field-error";
import type { SaveFailure, SaveResult } from "../autosave/save-request";
import { actionButton, startAutoSave } from "../autosave/save-state";
import { pageLocale } from "../ui/page-locale";
import type { Answer, CastApi, Refusal } from "./cast-api";
import type { MappingEditor } from "./mapping";
import { MappingSender } from "./mapping-sender";

const t = castMessages(pageLocale());
const PARAM = "mapping";

type OpenedStage = Pick<Stage, "id" | "name" | "version" | "shapeVersion">;

/** 見出しの下の知らせと、そこでできること。 */
interface Notice {
  readonly text: string;
  readonly actions?: readonly HTMLButtonElement[];
}

const QUIET: Notice = { text: "" };

/** 同じものを送り直しても通らない。 */
const REFUSED = { kind: "rejected", message: null, final: true } as const;

const failed = (failure: SaveFailure): SaveResult => ({ ok: false, failure });

export class MappingSaves {
  readonly #root: HTMLElement;
  readonly #api: CastApi;
  readonly #editor: MappingEditor;
  readonly #saver: AutoSaver;
  readonly #sender: MappingSender;
  #stage: OpenedStage | null = null;
  /** 自分がこのステージに保存したもの。 */
  #own: MappingSummary[] = [];
  /** 開いているもの。まだ保存していなければ null。 */
  #opened: (MappingSummary & { readonly own: boolean }) | null = null;
  /** 最後に開いた・保存したときの形と名前。違えば保存していない変更がある。 */
  #saved: { readonly mapping: CastMapping; readonly name: string };
  /**
   * 操作する人が選んだもの。マッピングを決めていない作品 (#1439) は、これで映す。まだ保存して
   * いなければ ID は無い。
   */
  #base: { readonly id: string | null; readonly mapping: CastMapping };
  #busy = false;
  /** 変更を見終えた形。 */
  #seen: CastMapping;
  /** 変えていなくても、今のステージに合わせた形として残す。 */
  #confirming = false;
  /** 別の画面で先に変わった。どちらを残すか選ぶまで送らない。 */
  #conflicted = false;
  /** 一覧に出している中身。 */
  #listed = "";
  /** 前の状態に戻すための控えと、それを持つマッピングの ID。設定を開いたときに読む。 */
  #kept: { readonly of: string; readonly versions: readonly KeptMapping[] } = {
    of: "",
    versions: [],
  };
  /** 前の状態に戻した。戻す前の形が控えに残るまで、控えるよう頼む。 */
  #restoring = false;
  /** 開いたときに気付いたこと・断られた理由。 */
  #notice = QUIET;

  /** `onState` は、保存の状態が変わるたびに呼ぶ。 */
  constructor(
    root: HTMLElement,
    api: CastApi,
    editor: MappingEditor,
    onState: () => void
  ) {
    this.#root = root;
    this.#api = api;
    this.#editor = editor;
    this.#sender = new MappingSender(api);
    this.#seen = editor.mapping;
    this.#saved = { mapping: editor.mapping, name: "" };
    this.#base = { id: null, mapping: editor.mapping };
    this.#saver = startAutoSave(
      this.#part("save-state"),
      () => this.#collect(),
      {
        loginHref: root.dataset.loginHref,
        onState: () => {
          this.render();
          onState();
        },
      }
    );
    this.#name.addEventListener("input", () => {
      if (this.#name.value.trim() !== "") setFieldError(this.#name, null);
      if (this.#saves) this.#saver.touch();
      this.render();
    });
    this.#name.addEventListener("change", () => this.#saver.commit());
    this.#part("settings").addEventListener("click", () =>
      this.#showSettings(
        this.#part("settings").getAttribute("aria-expanded") !== "true"
      )
    );
    this.#form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.#saver.commit();
    });
    this.#part("duplicate").addEventListener(
      "click",
      () => void this.#duplicate()
    );
    this.#keptList.addEventListener(
      "change",
      () =>
        void this.#restore(
          this.#kept.versions[Number(this.#keptList.value || -1)]
        )
    );
    this.#list.addEventListener(
      "change",
      () => void this.#choose(this.#list.value)
    );
  }

  /** 控えを読み直す。読めなければ欄を出さない。 */
  async #loadKept(): Promise<void> {
    const opened = this.#opened;
    if (opened?.own !== true) return;
    const answer = await this.#api.keptMappings(opened.id);
    if (this.#opened?.id !== opened.id) return;
    this.#kept = { of: opened.id, versions: answer.ok ? answer.value : [] };
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    this.#keptList.replaceChildren(
      new Option(t.pickKept, ""),
      ...this.#kept.versions.map(
        ({ savedAt }, index) =>
          new Option(
            formatDateTime(savedAt, timeZone, pageLocale()),
            String(index)
          )
      )
    );
    this.render();
  }

  /** 控えの形に戻す。戻す前の形は、先に送り切って控えに残す。 */
  async #restore(kept: KeptMapping | undefined): Promise<void> {
    const stage = this.#stage;
    this.#keptList.value = "";
    if (stage === null || kept === undefined || this.#busy) return;
    const { of } = this.#kept;
    await this.#saver.flush();
    if (this.#opened?.id !== of) return;
    if (this.dirty) {
      this.#notice = { text: t.mappingKept };
      this.render();
      return;
    }
    const resized = this.#editor.open(kept.mapping);
    this.#seen = this.#editor.mapping;
    this.#restoring = true;
    this.#saver.commit();
    await this.#saver.flush();
    const text = this.#movedText(stage, kept, resized);
    if (text !== "" && !this.dirty) this.#notice = { text };
    await this.#loadKept();
  }

  /** 保存していない変更があるか。ステージを開いていなければ保存できないので、無いとみなす。 */
  get dirty(): boolean {
    return this.#changed || this.#saver.state.status === "saving";
  }

  get #changed(): boolean {
    return (
      this.#stage !== null &&
      (this.#editor.mapping !== this.#saved.mapping ||
        this.#name.value.trim() !== this.#saved.name)
    );
  }

  /** 残せるか。ログインせずに見ている人 (#1114) は、動かしても残らない。 */
  get #saves(): boolean {
    return this.#stage !== null && !this.#root.hasAttribute("data-visitor");
  }

  /** 編集の形か選択が変わった。形が変わっていれば、手が止まってから送る。 */
  changed(): void {
    const { mapping } = this.#editor;
    if (mapping !== this.#seen && this.#saves) this.#saver.touch();
    this.#seen = mapping;
    this.render();
  }

  /** ステージを開いた。URL が指すものか、最後に保存した自分のものを開く。 */
  async start(stage: OpenedStage): Promise<void> {
    this.#stage = stage;
    this.#saved = { mapping: this.#editor.mapping, name: stage.name };
    this.#base = { id: null, mapping: this.#editor.mapping };
    this.#name.value = stage.name;
    this.#saver.reset();
    const listed = await this.#api.ownMappings(stage.id);
    if (listed.ok) this.#own = [...listed.value];
    else this.#notice = { text: listed.refusal.message };
    const wanted =
      new URL(window.location.href).searchParams.get(PARAM) ?? this.#own[0]?.id;
    // 一覧を待つ間に合わせ始めていたら、上書きしない。
    if (wanted !== undefined && !this.dirty) await this.#pick(wanted);
    this.render();
  }

  /** 開いているステージ。 */
  get stageId(): string | null {
    return this.#stage?.id ?? null;
  }

  /** 開いているステージの版。 */
  get stageVersion(): number | null {
    return this.#stage?.version ?? null;
  }

  /** 開いているマッピング。保存したものでなければ null。 */
  get opened(): MappingSummary | null {
    return this.#opened;
  }

  /** マッピングを決めていない作品に使うものの ID。 */
  get baseId(): string | null {
    return this.#base.id;
  }

  /** このステージで選べるもの。自分が保存したものと、開いているもの。 */
  get choices(): readonly MappingSummary[] {
    const opened = this.#opened;
    return opened === null || opened.own ? this.#own : [opened, ...this.#own];
  }

  /**
   * 作品に決めたマッピング (#1439) に替える用意をする。`value` を呼ぶと替わる。`id` が null なら、
   * 操作する人が選んだものに戻す。残りは先に送り、送れないものがあれば、替えずに残す。
   */
  async prepare(
    id: string | null,
    signal?: AbortSignal
  ): Promise<Answer<() => void>> {
    const stage = this.#stage;
    const already = () => (id ?? this.#base.id) === (this.#opened?.id ?? null);
    const stay: Answer<() => void> = { ok: true, value: () => undefined };
    if (stage === null || already()) return stay;
    await this.#saver.flush();
    // 送って自分のものになると、戻る先も変わる。
    if (already()) return stay;
    const base = this.#base;
    const wanted = id ?? base.id;
    let stored: StoredMapping | null = null;
    if (wanted !== null) {
      const answer = await this.#api.mapping(wanted, signal);
      if (!answer.ok) return answer;
      stored = answer.value;
      if (stored.stageId !== stage.id)
        return {
          ok: false,
          refusal: { kind: "mapping", message: t.otherStage },
        };
    }
    return {
      ok: true,
      value: () => {
        if (this.dirty) {
          this.#notice = { text: t.mappingKept };
        } else if (stored !== null) this.#show(stage, stored);
        else this.#showUnsaved(stage, base.mapping);
        this.render();
      },
    };
  }

  /** まだ保存していない、はじめの形に戻す。 */
  #showUnsaved(stage: OpenedStage, mapping: CastMapping): void {
    this.#editor.open(mapping);
    this.#opened = null;
    this.#name.value = stage.name;
    this.#saved = { mapping: this.#editor.mapping, name: stage.name };
    this.#base = { id: null, mapping: this.#editor.mapping };
    this.#settle();
    const url = new URL(window.location.href);
    url.searchParams.delete(PARAM);
    window.history.replaceState(window.history.state, "", url);
  }

  /** 開いた形から始める。前のものの残りと知らせは持ち越さない。 */
  #settle(): void {
    this.#notice = QUIET;
    this.#conflicted = false;
    this.#confirming = false;
    this.#restoring = false;
    this.#seen = this.#editor.mapping;
    setFieldError(this.#name, null);
    this.#sender.forget();
    this.#saver.reset();
  }

  render(): void {
    const own = this.#opened?.own === true;
    const staged = this.#stage !== null;
    this.#part("no-stage").hidden = staged;
    this.#part("name-row").hidden = !staged;
    if (staged) this.#setText("save-title", this.#name.value.trim() || "–");
    this.#part("list-row").hidden = this.#own.length === 0;
    this.#part("kept-row").hidden =
      !own ||
      this.#kept.of !== this.#opened!.id ||
      this.#kept.versions.length === 0;
    const options = this.#own.map(({ id, name }) => new Option(name, id));
    if (!own) {
      const { owner, name } = this.#opened ?? {};
      options.unshift(
        new Option(
          owner === undefined ? t.newMapping : t.mappingBy(name!, owner),
          ""
        )
      );
    }
    // 点を動かすたびに呼ばれるので、変わったときだけ作り直す。
    const key = JSON.stringify(options.map(({ value, text }) => [value, text]));
    if (key !== this.#listed) this.#list.replaceChildren(...options);
    this.#listed = key;
    this.#list.value = own ? this.#opened!.id : "";
    this.#list.disabled = this.#busy;
    const duplicate = this.#part<HTMLButtonElement>("duplicate");
    duplicate.disabled = this.#busy;
    duplicate.hidden = !own;
    // まだ何も作っていなければ、保存済みとも言わない。
    this.#part("save-state").hidden =
      !this.#saves ||
      (this.#opened === null && this.#saver.state.status === "saved");
    this.#renderNotice();
  }

  #renderNotice(): void {
    const { text, actions = [] } = this.#notice;
    this.#part("save-notice").hidden = text === "";
    this.#setText("notice-text", text);
    const shown = this.#part("notice-actions");
    if (actions.some((action, index) => shown.children[index] !== action))
      shown.replaceChildren(...actions);
    shown.hidden = actions.length === 0;
  }

  #showSettings(open: boolean): void {
    this.#part("settings-body").hidden = !open;
    this.#part("settings").setAttribute("aria-expanded", String(open));
    if (open) void this.#loadKept();
  }

  /** 一覧から選んだものに替える。残りは先に送り、送れないものがあれば替えない。 */
  async #choose(id: string): Promise<void> {
    await this.#saver.flush();
    if (!this.dirty) await this.#pick(id);
    else this.#notice = { text: t.mappingKept };
    this.render();
  }

  /** 操作する人が選んだものを開く。 */
  async #pick(id: string): Promise<void> {
    await this.#open(id);
    if (this.#opened?.id === id) this.#rebase();
  }

  /** 開いているものを、マッピングを決めていない作品にも使う。 */
  #rebase(): void {
    this.#base = {
      id: this.#opened?.id ?? null,
      mapping: this.#editor.mapping,
    };
  }

  async #open(id: string): Promise<void> {
    const stage = this.#stage;
    if (stage === null || id === "" || this.#busy) return;
    const before = this.#editor.mapping;
    this.#busy = true;
    this.render();
    const answer = await this.#api.mapping(id);
    this.#busy = false;
    if (!answer.ok) this.#notice = { text: answer.refusal.message };
    else if (answer.value.stageId !== stage.id)
      this.#notice = { text: t.otherStage };
    // 答えを待つ間に動かした形を、読み込んだ形で消さない。
    else if (this.#editor.mapping === before) this.#show(stage, answer.value);
    if (!this.#part("settings-body").hidden) void this.#loadKept();
    this.#resume();
  }

  #show(stage: OpenedStage, stored: StoredMapping): void {
    if (stored.mapping === null) return;
    const resized = this.#editor.open(stored.mapping);
    this.#name.value = stored.name;
    this.#remember(stored);
    this.#settle();
    const text = this.#movedText(
      stage,
      { ...stored, mapping: stored.mapping },
      resized
    );
    if (text === "") return;
    // 見ただけでは書き換えない。このまま使うと決めたか、触ったときに、今のステージの版で残す。
    const confirm = actionButton(t.useAsIs, () => {
      this.#confirming = true;
      this.#saver.commit();
    });
    this.#notice = { text, actions: this.#opened?.own ? [confirm] : [] };
  }

  /** 合わせた後にステージが変わっていれば、確かめる所を言う。変わっていなければ空。 */
  #movedText(
    stage: OpenedStage,
    fitted: Pick<KeptMapping, "mapping" | "stageVersion" | "stageShapeVersion">,
    resized: number
  ): string {
    if (resized > 0) return t.outputsReset(resized);
    // 出力の上の位置で持つ面・マスク・補正は、プロジェクタが動いただけでも合わなくなる。投影面への配置は、
    // 投影面の形が変わったときだけ確かめればよい (ADR 0151 決定 7・ADR 1393)。
    const { placements, outputs } = fitted.mapping;
    const onSurfaces =
      placements !== undefined &&
      outputs.every(({ masks, correction }) => !masks.length && !correction);
    const moved = onSurfaces
      ? fitted.stageShapeVersion !== stage.shapeVersion
      : fitted.stageVersion !== stage.version;
    return moved ? t.stageMoved(fitted.stageVersion, stage.version) : "";
  }

  /** 読み書きの間に変えた分を、送る予約に戻す。 */
  #resume(): void {
    if (this.#changed && this.#saves) this.#saver.touch();
    this.render();
  }

  #input(stage: OpenedStage, name = this.#name.value.trim()): MappingInput {
    return {
      name,
      stageVersion: stage.version,
      stageShapeVersion: stage.shapeVersion,
      mapping: this.#editor.mapping,
      ...(this.#restoring && { keep: true }),
    };
  }

  /** いま送るもの。自分のものなら上書きし、そうでなければ新しく作る。 */
  #collect(): Collected {
    const stage = this.#stage;
    if (
      stage === null ||
      !this.#saves ||
      // 開いている途中と複製している途中は、終わってから送る。
      this.#busy ||
      !(this.#changed || this.#confirming)
    )
      return { kind: "clean" };
    if (this.#name.value.trim() === "") {
      setFieldError(this.#name, autosaveMessages(pageLocale()).blank);
      this.#showSettings(true);
      return { kind: "invalid" };
    }
    return {
      kind: "ready",
      send: () => this.#send(stage, this.#input(stage)),
      settled: () => undefined,
    };
  }

  async #send(stage: OpenedStage, input: MappingInput): Promise<SaveResult> {
    if (this.#conflicted) return failed(REFUSED);
    const opened = this.#opened;
    const target = opened?.own === true ? opened : null;
    const answer = await this.#sender.send(stage.id, target, this.#own, input);
    if (!answer.ok) return this.#refused(answer.refusal);
    this.#keep(answer.value, input);
    // 元の持ち主のものは変わっていない。黙って別のものにしない。
    this.#notice =
      opened !== null && target === null ? { text: t.copiedToMine } : QUIET;
    return { ok: true };
  }

  /** 保存できた形を、開いているものにする。 */
  #keep(stored: MappingSummary, input: MappingInput): void {
    const onBase = (this.#opened?.id ?? null) === this.#base.id;
    this.#own = [stored, ...this.#own.filter(({ id }) => id !== stored.id)];
    this.#remember(stored, input.mapping);
    this.#confirming = false;
    this.#restoring = false;
    if (onBase) this.#rebase();
  }

  /** 断られた理由は長くなりうるので、見出しではなく下の行に出す。 */
  #refused({ kind, message }: Refusal): SaveResult {
    if (kind === "login") return failed({ kind: "loggedOut" });
    if (kind === "offline")
      return failed({ kind: navigator.onLine ? "server" : "offline" });
    if (kind === "conflict") {
      this.#conflicted = true;
      this.#notice = {
        text: t.mappingConflict,
        actions: [
          actionButton(t.reload, () => void this.#reload()),
          actionButton(t.duplicate, () => void this.#duplicate()),
        ],
      };
      return failed(REFUSED);
    }
    this.#notice = { text: message };
    return failed({ ...REFUSED, final: false });
  }

  /** ここでの変更を捨て、別の画面で変えた形を開く。 */
  async #reload(): Promise<void> {
    if (this.#opened !== null) await this.#open(this.#opened.id);
  }

  /** 今の形を、新しいマッピングにして開く。 */
  async #duplicate(): Promise<void> {
    const stage = this.#stage;
    if (stage === null || this.#busy) return;
    await this.#saver.flush();
    const name = this.#name.value.trim() || this.#saved.name;
    const input = this.#input(
      stage,
      t.copyName(name).slice(0, MAPPING_NAME_MAX_LENGTH)
    );
    this.#busy = true;
    this.render();
    const answer = await this.#api.createMapping(stage.id, input);
    this.#busy = false;
    if (answer.ok) {
      this.#name.value = answer.value.name;
      this.#keep(answer.value, input);
      this.#settle();
      this.#showSettings(true);
      this.#name.select();
    } else this.#notice = { ...this.#notice, text: answer.refusal.message };
    this.#resume();
  }

  /** `stored` を開いているものにする。`mapping` は、保存した時点の編集の形。 */
  #remember(stored: MappingSummary, mapping = this.#editor.mapping): void {
    this.#opened = {
      ...stored,
      own: this.#own.some(({ id }) => id === stored.id),
    };
    this.#saved = { mapping, name: stored.name };
    const url = new URL(window.location.href);
    url.searchParams.set(PARAM, stored.id);
    window.history.replaceState(window.history.state, "", url);
  }

  get #form(): HTMLFormElement {
    return this.#part("saves");
  }

  get #name(): HTMLInputElement {
    return this.#part("save-name");
  }

  get #list(): HTMLSelectElement {
    return this.#part<HTMLSelectElement>("save-list");
  }

  get #keptList(): HTMLSelectElement {
    return this.#part<HTMLSelectElement>("kept-list");
  }

  /** 読み上げる欄なので、変わったときだけ書く。 */
  #setText(name: string, text: string): void {
    const element = this.#part<HTMLElement>(name);
    if (element.textContent !== text) element.textContent = text;
    element.hidden = text === "";
  }

  #part<T = HTMLElement>(name: string): T {
    const found = this.#root.querySelector(`[data-map="${name}"]`);
    if (found === null) throw new Error(`部品がありません: ${name}`);
    return found as T;
  }
}
