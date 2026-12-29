/**
 * 作品に書いた CSS とスクリプトをエディタに当てる (#491 / ADR 0491)。
 *
 * 当てるのは 2 つ。本人の「backstage」という名前の作品 (全体) と、いま開いている作品 (個別) の、`editor.css`
 * と `editor.js`。全体の後に個別を重ねるので、同じ所を変えていれば個別が勝つ。`editor.json` のうち、パネルに
 * 無い設定 (settings/monaco-settings.ts) もここから渡す。パネルの項目は settings/setting-layers.ts が持つ。
 *
 * - CSS と設定はすぐ当てる。全体の分は端末に残し、次に開いたときはそれを先に出す
 * - スクリプトは、この端末で本人が中身を見て動かすと答えたものだけを動かす。中身が 1 文字でも変われば
 *   尋ね直す。人の作品を派生したり、アカウントや Gist が乗っ取られたりしても、知らないコードが勝手に
 *   動かないようにするため
 * - 尋ねている間は CSS を外す。人の書いた CSS が、確かめる画面を別のものに見せられないようにするため
 * - 動かしたものは取り消せないので、直した分は読み込み直してから効く
 */

import {
  EMPTY_EDITOR_FILES,
  type EditorFiles,
} from "../../lib/sketches/editor-files";

/** この端末に残すもの。 */
export interface EditorSketchRecord {
  readonly userId: number;
  /** 前に当てた、全体の設定と CSS。 */
  readonly settings: string;
  readonly css: string;
  /** 動かすと答えたスクリプト。新しいものほど後ろ。 */
  readonly approved: readonly string[];
  /** 動かさないと答えたスクリプト。 */
  readonly declined: readonly string[];
}

/** 答えを残す数。あふれた古いものは、また尋ねる。 */
const ANSWERS_KEPT = 50;

/** サーバーの答え。 */
export interface BackstageAnswer {
  readonly userId: number;
  readonly sketchId: string | null;
  /** 今は中身を読めなければ null。 */
  readonly files: EditorFiles | null;
}

/** どちらのスクリプトか。 */
export type ScriptSource = "backstage" | "open";

export interface EditorSketchView {
  /** 開いている作品のスクリプトが動いていないか。 */
  readonly openWaiting: boolean;
  /** まだ答えていないスクリプトがあると知らせるか。書いている間は知らせない。 */
  readonly notify: boolean;
  /** 当てているものがあるか。 */
  readonly active: boolean;
}

export interface EditorSketchOptions {
  /** セーフモード。何も当てない。 */
  readonly safe: boolean;
  readonly record: EditorSketchRecord | null;
  /** 開いている作品。保存前なら null。 */
  openSketchId(): string | null;
  /** 開いている作品の中身。まだ本人のものになっていなければ空。 */
  openFiles(): EditorFiles;
  /** 全体に当てる作品を引く。ログインしていなければ null、届かなければ投げる。 */
  load(): Promise<BackstageAnswer | null>;
  /** スクリプトを見せて、動かすかを尋ねる。 */
  ask(source: ScriptSource, script: string): Promise<boolean>;
  setCss(backstage: string, open: string): void;
  setSettings(backstage: string, open: string): void;
  run(script: string): void;
  reload(): void;
  store(record: EditorSketchRecord | null): void;
  onView(view: EditorSketchView): void;
}

/** 動かすものが無いか。行のコメントだけなら、尋ねるまでもない。 */
const isBlank = (script: string) =>
  script.split(/[\r\n\u2028\u2029]/).every((line) => /^\s*(\/\/|$)/.test(line));

const SOURCES: readonly ScriptSource[] = ["backstage", "open"];

export class EditorSketch {
  readonly #options: EditorSketchOptions;
  /** 開いたときの、開いている作品のスクリプト。書き換えた後は、知らせずに待つ。 */
  readonly #openedScript: string;
  readonly #ran = new Map<ScriptSource, string>();
  #record: EditorSketchRecord | null;
  #answer: BackstageAnswer | null = null;
  /** サーバーの答えを聞けたか。 */
  #answered = false;
  #asking = false;

  constructor(options: EditorSketchOptions) {
    this.#options = options;
    this.#record = options.record;
    this.#openedScript = options.openFiles().script;
    this.sync();
  }

  /** 全体に当てる作品。無いか、まだ分からなければ null。 */
  get backstageId(): string | null {
    return this.#answer?.sketchId ?? null;
  }

  /** 全体に当てる作品を聞けたか。聞けるまでは、`backstageId` が null でも、無いとは言えない。 */
  get answered(): boolean {
    return this.#answered;
  }

  /** 全体に当てる作品を開いているか。 */
  get backstageOpen(): boolean {
    const open = this.#options.openSketchId();
    return open !== null && open === this.backstageId;
  }

  #files(source: ScriptSource): EditorFiles {
    if (source === "open") return this.#options.openFiles();
    // 開いているなら、書いているそばから個別として当たる。
    if (this.backstageOpen || this.#answer?.sketchId === null)
      return EMPTY_EDITOR_FILES;
    return (
      this.#answer?.files ?? {
        settings: this.#record?.settings ?? "",
        css: this.#record?.css ?? "",
        script: "",
      }
    );
  }

  /** 全体に当てる作品を引き、動かすと答えてあるスクリプトを動かす。 */
  async start(): Promise<void> {
    let answer: BackstageAnswer | null;
    try {
      answer = await this.#options.load();
    } catch {
      return;
    }
    this.#answer = answer;
    this.#answered = true;
    // 別の人の端末の記録は使わない。
    if (answer === null || answer.userId !== this.#record?.userId)
      this.#setRecord(null);
    for (const source of SOURCES) {
      const { script } = this.#files(source);
      if (this.#record?.approved.includes(script)) this.#run(source, script);
    }
    this.sync();
  }

  /** 当て直す。開いている作品の中身か、開いている作品が変わったら呼ぶ。 */
  sync(): void {
    const { safe } = this.#options;
    const backstage = this.#files("backstage");
    const open = this.#files("open");
    if (!safe && !this.#asking) this.#options.setCss(backstage.css, open.css);
    if (!safe) this.#options.setSettings(backstage.settings, open.settings);
    const { settings, css } = this.backstageOpen ? open : backstage;
    // 今は読めないだけなら、前の分を残す。
    if (
      this.#answer !== null &&
      (this.#record?.css !== css || this.#record.settings !== settings)
    )
      this.#remember({ settings, css });

    this.#options.onView({
      openWaiting: this.#waits("open"),
      notify: this.#unanswered().length > 0,
      active: [backstage, open].some(
        ({ css, script }) => css !== "" || !isBlank(script)
      ),
    });
  }

  /**
   * 尋ねている間、CSS を外す。人の書いた CSS が、確かめる画面を別のものに見せられないようにする。
   */
  async askWithoutCss(ask: () => Promise<boolean>): Promise<boolean> {
    this.#asking = true;
    this.#options.setCss("", "");
    try {
      return await ask();
    } finally {
      this.#asking = false;
      this.sync();
    }
  }

  /** まだ答えていないスクリプトを、全体、個別の順に尋ねる。 */
  async review(): Promise<void> {
    for (const source of this.#unanswered()) await this.#ask(source);
  }

  /** 開いている作品のスクリプトを尋ねる。 */
  async reviewOpen(): Promise<void> {
    if (this.#waits("open")) await this.#ask("open");
  }

  #waits(source: ScriptSource): boolean {
    const { script } = this.#files(source);
    return (
      !this.#options.safe &&
      !isBlank(script) &&
      script !== this.#ran.get(source)
    );
  }

  #unanswered(): readonly ScriptSource[] {
    return SOURCES.filter((source) => {
      const { script } = this.#files(source);
      return (
        this.#waits(source) &&
        !this.#record?.declined.includes(script) &&
        (source === "backstage" || script === this.#openedScript)
      );
    });
  }

  async #ask(source: ScriptSource): Promise<void> {
    const { script } = this.#files(source);
    const run = await this.askWithoutCss(() =>
      this.#options.ask(source, script)
    );
    const without = (answers: readonly string[] = []) =>
      answers.filter((answer) => answer !== script);
    const approved = without(this.#record?.approved);
    const declined = without(this.#record?.declined);
    (run ? approved : declined).push(script);
    this.#remember({
      approved: approved.slice(-ANSWERS_KEPT),
      declined: declined.slice(-ANSWERS_KEPT),
    });
    if (run && this.#ran.has(source)) this.#options.reload();
    else if (run) this.#run(source, script);
    this.sync();
  }

  #run(source: ScriptSource, script: string): void {
    if (this.#options.safe || isBlank(script)) return;
    this.#ran.set(source, script);
    this.#options.run(script);
  }

  #remember(patch: Partial<EditorSketchRecord>): void {
    // ログインしていない間の答えは残さない。誰のものか決まらない。
    if (this.#answer === null) return;
    this.#setRecord({
      settings: "",
      css: "",
      approved: [],
      declined: [],
      ...this.#record,
      ...patch,
      userId: this.#answer.userId,
    });
  }

  #setRecord(record: EditorSketchRecord | null): void {
    if (record === null && this.#record === null) return;
    this.#record = record;
    this.#options.store(record);
  }
}
