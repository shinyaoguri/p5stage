/**
 * 本人のエディタに当てるスケッチ (#491 / ADR 0491) の、当て方と確認。
 *
 * 当てるのは、アカウントが選んだ作品の `editor.css` と `editor.js`。その作品を開いている間は、書いて
 * いる中身をそのまま当てる。
 *
 * - CSS はすぐ当てる。前に当てた分を端末に残し、次に開いたときはそれを先に出す
 * - スクリプトは、この端末で本人が中身を見て動かすと答えたものだけを動かす。中身が 1 文字でも変われば
 *   尋ね直す。アカウントや Gist が乗っ取られても、知らないコードが全端末で勝手に動かないようにするため
 * - スクリプトは、いまログインしている人の作品だとサーバーに確かめてから動かす。同じ端末を使う別の人の
 *   セッションで動かさない
 * - 動かしたものは取り消せないので、直した分は読み込み直してから効く
 */

import {
  EMPTY_EDITOR_FILES,
  type EditorFiles,
} from "../../lib/sketches/editor-files";

/** この端末に残すもの。 */
export interface EditorSketchRecord {
  readonly userId: number;
  readonly css: string;
  /** 動かすと答えたスクリプト。 */
  readonly approved: string | null;
  /** 動かさないと答えたスクリプト。変わるまで尋ねない。 */
  readonly declined: string | null;
}

/** サーバーの答え。 */
export interface EditorSketchAnswer {
  readonly userId: number;
  readonly sketchId: string | null;
  /** 今は中身を読めなければ null。 */
  readonly files: EditorFiles | null;
}

export interface EditorSketchView {
  /** 開いている作品が、エディタに当てる作品か。`offer` は、当てられるがまだ使っていない。 */
  readonly open: "other" | "offer" | "creating" | "using";
  /** 動いていないスクリプトがあるか。 */
  readonly scriptWaiting: boolean;
  /** 帯で知らせるか。書いている間と、動かさないと答えた後は知らせない。 */
  readonly notify: boolean;
}

export interface EditorSketchOptions {
  /** セーフモード。何も当てない。 */
  readonly safe: boolean;
  readonly record: EditorSketchRecord | null;
  /** 開いている作品。保存前なら null。 */
  openSketchId(): string | null;
  openFiles(): EditorFiles;
  /** 開いている作品がエディタ用のファイルを持つか。 */
  openHasFiles(): boolean;
  /** 初めての 1 つを作っている間か。作品にした時点で使い始める。 */
  readonly creating: boolean;
  /** 選んでいる作品を引く。ログインしていなければ null、届かなければ投げる。 */
  load(): Promise<EditorSketchAnswer | null>;
  /** 使う作品を選ぶ (null でやめる)。断られたら投げる。 */
  choose(sketchId: string | null): Promise<void>;
  /** スクリプトを見せて、動かすかを尋ねる。 */
  ask(script: string): Promise<boolean>;
  setCss(css: string): void;
  run(script: string): void;
  reload(): void;
  store(record: EditorSketchRecord | null): void;
  onView(view: EditorSketchView): void;
}

/** 動かすものが無いか。行のコメントだけなら、尋ねるまでもない。 */
const isBlank = (script: string) =>
  script.split(/[\r\n\u2028\u2029]/).every((line) => /^\s*(\/\/|$)/.test(line));

export class EditorSketch {
  readonly #options: EditorSketchOptions;
  #record: EditorSketchRecord | null;
  #answer: EditorSketchAnswer | null = null;
  #creating: boolean;
  #ran: string | null = null;

  constructor(options: EditorSketchOptions) {
    this.#options = options;
    this.#record = options.record;
    this.#creating = options.creating;
    this.sync();
  }

  /** 使っている作品。選んでいないか、まだ分からなければ null。 */
  get sketchId(): string | null {
    return this.#answer?.sketchId ?? null;
  }

  /** 開いている作品の中身を、書いているそばから当てるか。 */
  get #live(): boolean {
    const open = this.#options.openSketchId();
    return this.#creating || (open !== null && open === this.sketchId);
  }

  /** いま当てる中身。読めない間は、前に当てた CSS だけを残す。 */
  get #files(): EditorFiles {
    if (this.#live) return this.#options.openFiles();
    if (this.#answer?.sketchId === null) return EMPTY_EDITOR_FILES;
    return this.#answer?.files ?? { css: this.#record?.css ?? "", script: "" };
  }

  /** 選んでいる作品を引いて当てる。確認の済んだスクリプトは、ここで動かす。 */
  async start(): Promise<void> {
    let answer: EditorSketchAnswer | null;
    try {
      answer = await this.#options.load();
    } catch {
      return;
    }
    this.#answer = answer;
    // 別の人の端末の記録は使わない。
    if (answer === null || answer.userId !== this.#record?.userId)
      this.#setRecord(null);
    this.sync();
    const { script } = this.#files;
    if (!isBlank(script) && script === this.#record?.approved)
      this.#run(script);
  }

  /** 当て直す。開いている作品の中身か、開いている作品が変わったら呼ぶ。 */
  sync(): void {
    const { safe } = this.#options;
    const files = this.#files;
    if (!safe) this.#options.setCss(files.css);
    if (this.#answer !== null && this.#record?.css !== files.css)
      this.#remember({ css: files.css });

    const waiting =
      !safe && !isBlank(files.script) && files.script !== this.#ran;
    const open = this.#options.openSketchId();
    this.#options.onView({
      open: this.#live
        ? this.#creating
          ? "creating"
          : "using"
        : open !== null && this.#answer !== null && this.#options.openHasFiles()
          ? "offer"
          : "other",
      scriptWaiting: waiting,
      notify: waiting && !this.#live && files.script !== this.#record?.declined,
    });
  }

  /** 開いている作品を使い始める。 */
  async use(sketchId: string): Promise<void> {
    try {
      await this.#options.choose(sketchId);
      // 開いた後にログインした間は、誰の端末の記録かがまだ決まっていない。
      this.#answer ??= await this.#options.load();
      if (this.#answer !== null)
        this.#answer = {
          ...this.#answer,
          sketchId,
          files: this.#options.openFiles(),
        };
    } finally {
      this.#creating = false;
      this.sync();
    }
  }

  async stop(): Promise<void> {
    await this.#options.choose(null);
    if (this.#answer !== null)
      this.#answer = { ...this.#answer, sketchId: null, files: null };
    this.sync();
    if (this.#ran !== null) this.#options.reload();
  }

  /** スクリプトを見せて尋ね、答えをこの端末に残す。 */
  async review(): Promise<void> {
    const { script } = this.#files;
    if (this.#options.safe || isBlank(script)) return;
    const run = await this.#options.ask(script);
    this.#remember(
      run ? { approved: script, declined: null } : { declined: script }
    );
    if (!run) this.sync();
    else if (this.#ran === null) this.#run(script);
    else this.#options.reload();
  }

  #run(script: string): void {
    if (this.#options.safe || this.#ran !== null) return;
    this.#ran = script;
    this.#options.run(script);
    this.sync();
  }

  #remember(patch: Partial<EditorSketchRecord>): void {
    // ログインしていない間の答えは残さない。誰のものか決まらない。
    if (this.#answer === null) return;
    this.#setRecord({
      css: "",
      approved: null,
      declined: null,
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
