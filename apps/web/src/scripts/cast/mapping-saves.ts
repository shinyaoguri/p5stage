/**
 * マッピングの保存と読み込み (#1349)。何を開いていて、保存していない変更があるかを持ち、
 * パネルの見出し (`MappingHead.astro`) に出す。
 *
 * 開いているマッピングの ID は URL (`mapping`) に出す。他の人のマッピングも ID で開けて、保存すると
 * 自分の新しいマッピングになる (ADR 0118 決定 6)。
 */

import type { CastMapping } from "@p5stage/shared";

import type {
  MappingInput,
  MappingSummary,
  StoredMapping,
} from "../../lib/cast/mappings";
import { castMessages } from "../../lib/i18n/cast";
import type { Stage } from "../../lib/stages/model";
import { pageLocale } from "../ui/page-locale";
import type { Answer, CastApi } from "./cast-api";
import type { MappingEditor } from "./mapping";

const t = castMessages(pageLocale());
const PARAM = "mapping";

type OpenedStage = Pick<Stage, "id" | "name" | "version" | "shapeVersion">;

export class MappingSaves {
  readonly #root: HTMLElement;
  readonly #api: CastApi;
  readonly #editor: MappingEditor;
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
  /** 一覧に出している中身。 */
  #listed = "";
  /** 開いたときに気付いたこと・断られた理由。 */
  #notice = "";

  constructor(root: HTMLElement, api: CastApi, editor: MappingEditor) {
    this.#root = root;
    this.#api = api;
    this.#editor = editor;
    this.#saved = { mapping: editor.mapping, name: "" };
    this.#base = { id: null, mapping: editor.mapping };
    this.#name.addEventListener("input", () => this.render());
    this.#part("settings").addEventListener("click", () =>
      this.#showSettings(
        this.#part("settings").getAttribute("aria-expanded") !== "true"
      )
    );
    // 名前が空のまま保存しようとしたら、直す欄を見せる。
    this.#name.addEventListener("invalid", () => this.#showSettings(true));
    this.#form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.#save(this.#opened?.own === true ? this.#opened : null);
    });
    this.#part("save-new").addEventListener(
      "click",
      () => void this.#save(null)
    );
    this.#part("revert").addEventListener("click", () => {
      this.#name.value = this.#saved.name;
      this.#editor.open(this.#saved.mapping);
      this.#saved = { ...this.#saved, mapping: this.#editor.mapping };
      this.render();
    });
    this.#list.addEventListener(
      "change",
      () => void this.#choose(this.#list.value)
    );
  }

  /** 保存していない変更があるか。ステージを開いていなければ保存できないので、無いとみなす。 */
  get dirty(): boolean {
    return (
      this.#stage !== null &&
      (this.#editor.mapping !== this.#saved.mapping ||
        this.#name.value.trim() !== this.#saved.name)
    );
  }

  /** ステージを開いた。URL が指すものか、最後に保存した自分のものを開く。 */
  async start(stage: OpenedStage): Promise<void> {
    this.#stage = stage;
    this.#saved = { mapping: this.#editor.mapping, name: stage.name };
    this.#base = { id: null, mapping: this.#editor.mapping };
    this.#name.value = stage.name;
    this.render();
    const listed = await this.#api.ownMappings(stage.id);
    if (listed.ok) this.#own = [...listed.value];
    else this.#notice = listed.refusal.message;
    const wanted =
      new URL(window.location.href).searchParams.get(PARAM) ?? this.#own[0]?.id;
    // 一覧を待つ間に合わせ始めていたら、上書きしない。
    if (wanted !== undefined && !this.dirty) await this.#choose(wanted);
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
   * 操作する人が選んだものに戻す。保存していない変更があれば、替えずに残す。
   */
  async prepare(
    id: string | null,
    signal?: AbortSignal
  ): Promise<Answer<() => void>> {
    const stage = this.#stage;
    const base = this.#base;
    const wanted = id ?? base.id;
    if (stage === null || wanted === (this.#opened?.id ?? null))
      return { ok: true, value: () => undefined };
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
          this.#notice = t.mappingKept;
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
    this.#notice = "";
    const url = new URL(window.location.href);
    url.searchParams.delete(PARAM);
    window.history.replaceState(window.history.state, "", url);
  }

  render(): void {
    const { dirty } = this;
    const own = this.#opened?.own === true;
    const staged = this.#stage !== null;
    this.#part("no-stage").hidden = staged;
    this.#part("name-row").hidden = !staged;
    this.#button("save").hidden = !staged;
    if (staged) this.#setText("save-title", this.#name.value.trim() || "–");
    this.#part("list-row").hidden = this.#own.length === 0;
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
    // 選び直すと、保存していない形が消える。
    this.#list.disabled = this.#busy || dirty;
    this.#button("save").disabled = this.#busy;
    this.#button("save-new").disabled = this.#busy;
    this.#button("save-new").hidden = !own;
    this.#button("revert").hidden = !dirty;
    this.#button("revert").disabled = this.#busy;
    this.#setText(
      "save-state",
      !staged ? "" : this.#busy ? t.saving : this.#state(dirty)
    );
    this.#setText("save-notice", this.#notice);
  }

  #showSettings(open: boolean): void {
    this.#part("settings-body").hidden = !open;
    this.#part("settings").setAttribute("aria-expanded", String(open));
  }

  #state(dirty: boolean): string {
    if (dirty) return t.unsavedMapping;
    return this.#opened === null ? t.mappingNotSaved : t.savedMapping;
  }

  /** 操作する人が選んだものを開く。 */
  async #choose(id: string): Promise<void> {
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
    if (!answer.ok) this.#notice = answer.refusal.message;
    else if (answer.value.stageId !== stage.id) this.#notice = t.otherStage;
    // 答えを待つ間に動かした形を、読み込んだ形で消さない。
    else if (this.#editor.mapping === before) this.#show(stage, answer.value);
    this.render();
  }

  #show(stage: OpenedStage, stored: StoredMapping): void {
    if (stored.mapping === null) return;
    const resized = this.#editor.open(stored.mapping);
    this.#name.value = stored.name;
    this.#remember(stored);
    // 出力の上の位置で持つ面・マスク・補正は、プロジェクタが動いただけでも合わなくなる。投影面への配置は、
    // 投影面の形が変わったときだけ確かめればよい (ADR 0151 決定 7・ADR 1393)。
    const { placements, outputs } = stored.mapping;
    const onSurfaces =
      placements !== undefined &&
      outputs.every(({ masks, correction }) => !masks.length && !correction);
    const moved = onSurfaces
      ? stored.stageShapeVersion !== stage.shapeVersion
      : stored.stageVersion !== stage.version;
    this.#notice =
      resized > 0
        ? t.outputsReset(resized)
        : moved
          ? t.stageMoved(stored.stageVersion, stage.version)
          : "";
  }

  /** `target` を上書きする。null なら新しく作る。 */
  async #save(target: MappingSummary | null): Promise<void> {
    const stage = this.#stage;
    if (stage === null || this.#busy || !this.#form.reportValidity()) return;
    const input: MappingInput = {
      name: this.#name.value.trim(),
      stageVersion: stage.version,
      stageShapeVersion: stage.shapeVersion,
      mapping: this.#editor.mapping,
    };
    this.#busy = true;
    this.#notice = "";
    this.render();
    const onBase = (this.#opened?.id ?? null) === this.#base.id;
    const answer = await (target === null
      ? this.#api.createMapping(stage.id, input)
      : this.#api.updateMapping(target.id, target.revision, input));
    this.#busy = false;
    if (answer.ok) {
      this.#own = [
        answer.value,
        ...this.#own.filter(({ id }) => id !== answer.value.id),
      ];
      this.#remember(answer.value, input.mapping);
      if (onBase) this.#rebase();
    } else this.#notice = answer.refusal.message;
    this.render();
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

  #button(name: string): HTMLButtonElement {
    return this.#part(name);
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
