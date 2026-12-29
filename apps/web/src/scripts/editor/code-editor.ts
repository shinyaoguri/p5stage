/**
 * 実行キャンバスに重なる透過エディタ (要件 3.1)。
 *
 * 移植元 canvastage との違いは 2 つ。
 *
 * - **ファイルごとに `ITextModel` を分ける**。あちらは単一モデルの `setValue` 切替
 *   だったため、タブを移ると undo 履歴が混ざる (別ファイルの編集が戻る) 。
 *   モデルを分けると undo 履歴・カーソル位置・言語がファイル単位で独立する
 * - 見た目の設定は設定パネル (1-5) が持つ。ここは受け取った設定を当てるだけで、
 *   既定値も範囲も持たない (正本は scripts/settings/definitions.ts)
 */

import {
  ASSET_MANIFEST_FILE,
  type ConsoleErrorLocation,
  type SketchFiles,
} from "@p5stage/shared";

import "../../styles/editor-overlay.css";
import type { Ground } from "../../lib/theme";
import type { EditorSettings } from "../settings/definitions";
import { editorOptionsFor, modelOptionsFor } from "../settings/editor-options";
import {
  mergeOptions,
  monacoOptions,
  type MonacoValues,
} from "../settings/monaco-settings";
import { registerColorSources } from "./color-sources";
import { colorSwatchSource } from "./color-swatch-source";
import { registerCompletionSources } from "./completion-sources";
import { ErrorMarks } from "./error-marks";
import { nextActiveFile } from "./file-actions";
import { htmlReferenceCompletionSource } from "./html-reference-completion-source";
import {
  getJavaScriptWorker,
  javascriptDefaults,
  jsonDefaults,
  monaco,
} from "./monaco";
import { MONACO_DEFAULTS, MONACO_SETTINGS } from "./monaco-setting-table";
import { resolveLanguage } from "./languages";
import type { LoaderProject } from "./loader-completion";
import { loaderCompletionSource } from "./loader-completion-source";
import { isRunShortcut } from "./run-shortcut";
import {
  SHORTCUT_IDS,
  chordFor,
  isMac,
  shortcutBindings,
  type Chord,
} from "../../lib/ui/shortcut-list";
import { snippetCompletionSource } from "./snippet-completion-source";
import { stringLiteralCompletionSource } from "./string-literal-completion-source";
import {
  DEFAULT_THEME_NAME,
  PALETTES,
  createThemeData,
  resolveThemeName,
  siteThemeData,
  syntaxColorsFor,
} from "./themes";

export interface CodeEditorOptions {
  /** 初期のファイル構成。表示順はこのオブジェクトのキー順。 */
  readonly files: SketchFiles;
  /** 最初に開くファイル。files に無ければ先頭のファイル。 */
  readonly activeFile?: string;
  /** 決まった名前の JSON に付ける、補完と確かめ。 */
  readonly jsonSchemas?: readonly {
    readonly uri: string;
    readonly fileMatch: string[];
    readonly schema: object;
  }[];
  /** 見た目の設定 (検証済みのもの)。 */
  readonly settings: EditorSettings;
  /** いまのサイトの地 (ADR 1298)。既定の配色の影と構文色が従う。 */
  readonly ground: Ground;
  /** ⌘/Ctrl+Enter が押された。 */
  onRun(): void;
  /** 編集された (引数は編集されたファイル名)。ドラフト保存 (1-6) の受け口。 */
  onChange?(fileName: string): void;
  /** ファイルの構成か、開いているファイルが変わった。タブの再描画に使う。 */
  onFilesChanged?(fileNames: readonly string[], activeFile: string): void;
}

/** 整形できる言語。それぞれの言語サービスが整形も持つ。 */
const FORMATTABLE = new Set([
  "javascript",
  "typescript",
  "html",
  "css",
  "json",
]);

const KEY_CODES: Record<Chord["key"], monaco.KeyCode> = {
  Enter: monaco.KeyCode.Enter,
  "\\": monaco.KeyCode.Backslash,
  "/": monaco.KeyCode.Slash,
  ArrowUp: monaco.KeyCode.UpArrow,
  ArrowDown: monaco.KeyCode.DownArrow,
  D: monaco.KeyCode.KeyD,
  F: monaco.KeyCode.KeyF,
  H: monaco.KeyCode.KeyH,
  S: monaco.KeyCode.KeyS,
};

/** 一覧 (shortcut-list.ts) のとおりに、コードの欄のキーを割り当てる。 */
function registerShortcuts(): monaco.IDisposable {
  const mac = isMac();
  return monaco.editor.addKeybindingRules(
    SHORTCUT_IDS.flatMap(shortcutBindings).flatMap((binding) => {
      if (binding.command === undefined) return [];
      const { mod, shift, alt, key } = chordFor(binding, mac);
      return {
        keybinding:
          (mod ? monaco.KeyMod.CtrlCmd : 0) |
          (shift ? monaco.KeyMod.Shift : 0) |
          (alt ? monaco.KeyMod.Alt : 0) |
          KEY_CODES[key],
        command: binding.command,
        when: "editorFocus",
      };
    })
  );
}

/** モデルの URI スキーム。実在するファイルではないことを名前で示す。 */
const MODEL_SCHEME = "inmemory";
const MODEL_AUTHORITY = "sketch";

let themesRegistered = false;

/** サイトに従わないテーマを Monaco に登録する (多重登録は無害だが一度で足りる)。 */
function registerThemes(): void {
  if (themesRegistered) return;
  themesRegistered = true;
  for (const [name, palette] of Object.entries(PALETTES)) {
    monaco.editor.defineTheme(name, createThemeData(palette));
  }
}

/** 既定の配色をサイトの地に合わせて登録する。使用中なら Monaco がその場で当て直す。 */
function defineSiteTheme(ground: Ground): void {
  monaco.editor.defineTheme(
    resolveThemeName(DEFAULT_THEME_NAME, ground.scheme),
    siteThemeData(ground)
  );
}

/**
 * JavaScript の診断 (赤線) を設定に合わせる (Issue #104 の段階 2)。構文エラーの検出は
 * 常に残す。
 *
 * **意味解析 (型の誤り) は既定で止める** (`semanticDiagnostics` の既定はオフ)。
 * instance mode や型定義の無いライブラリ (ml5 など) を使うスケッチに誤検知が出るため。
 *
 * オンにしたときは、JS のまま型を見る (`checkJs`) 一方で、p5 の書き方で必ず出る
 * 誤検知を 2 つ緩める。Monaco の既定は strict で、そのままでは `let img;` (`setup` で
 * 後から代入する定番の書き方) が暗黙の any に、`select("#box").mousePressed(...)` が
 * null かもしれない値への呼び出しになる。
 *
 * - `noImplicitAny: false`
 * - `strictNullChecks: false`
 *
 * 残るのは名前の打ち間違い (`Cannot find name`) と引数の数・型の食い違いで、これが
 * 検出したいもの。既定テンプレートは赤線 0 件のまま (e2e/completion.spec.ts が押さえる)。
 *
 * `javascriptDefaults` はモジュールのグローバルで、全部のエディタ・モデルに効く。
 * Monaco の JS の既定も意味解析なし (0.58 で確認) だが、上流の既定が変わると
 * 赤線だらけに転ぶので、オフのときも明示する。
 */
function configureJavaScriptDiagnostics(semantic: boolean): void {
  javascriptDefaults.setCompilerOptions({
    ...javascriptDefaults.getCompilerOptions(),
    checkJs: semantic,
    noImplicitAny: false,
    strictNullChecks: false,
  });
  javascriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: !semantic,
    noSyntaxValidation: false,
  });
}

/**
 * 型定義の登録は 1 回で足りる。`javascriptDefaults` はモジュールのグローバルで、
 * エディタを作り直しても言語サービスは生き続ける。
 */
let p5TypesRequested = false;

/**
 * p5.js の型定義を言語サービスへ渡す (Issue #104 / ADR 0021)。
 *
 * これを渡すまで補完の材料は `lib.dom` / `lib.esnext` しか無く、**p5 の API は
 * 1 件も出ない**。渡すと API 補完・引数名・オーバーロード・p5 リファレンスの
 * 説明文つきホバーまで一度に効く。
 *
 * **エディタの初期表示は待たせない**。動的 import の解決後に登録するので、補完は
 * 数百 ms 遅れて効き始める (初期 JS を削る話は Issue #18)。取り込みに失敗しても
 * エディタは動く — 補完の材料が増えないだけ。
 *
 * ファイルを跨ぐ補完のために `setEagerModelSync(true)` を足す案もあったが、
 * **要らなかった** (0.56 で真偽どちらでも `other.js` の関数が `sketch.js` の
 * 候補に出た。0.58 でも設定なしで出る)。効かない設定は置かない。この振る舞いは
 * e2e/completion.spec.ts が押さえている。
 */
function configureP5Types(): void {
  if (p5TypesRequested) return;
  p5TypesRequested = true;

  import("virtual:p5-types")
    .then(({ default: files }) => {
      for (const file of files) {
        javascriptDefaults.addExtraLib(file.content, file.filePath);
      }
    })
    .catch((error: unknown) => {
      console.warn("p5.js の型定義を読み込めませんでした", error);
    });
}

/** 資料のコード例が、エディタの配色に従うための CSS 変数。 */
function applySyntaxColors(settings: EditorSettings, ground: Ground): void {
  const colors = syntaxColorsFor(settings.editorTheme, ground);
  for (const [name, color] of Object.entries(colors))
    document.documentElement.style.setProperty(`--syntax-${name}`, color);
}

/** コードの上下の余白。 */
const CODE_PADDING_PX = 12;

export class CodeEditor {
  #reservedBottom = 0;
  readonly #editor: monaco.editor.IStandaloneCodeEditor;
  /** ファイル名 → モデル。挿入順がタブの並び順になる。 */
  readonly #models = new Map<string, monaco.editor.ITextModel>();
  /** ファイル名 → カーソル・スクロール位置。切り替えても編集位置が飛ばないようにする。 */
  readonly #viewStates = new Map<string, monaco.editor.ICodeEditorViewState>();
  readonly #errors = new ErrorMarks(this.#models);
  readonly #disposables: monaco.IDisposable[] = [];
  readonly #onFilesChanged: CodeEditorOptions["onFilesChanged"];
  readonly #onChange: CodeEditorOptions["onChange"];
  #activeFile: string;
  #settings: EditorSettings;
  #monacoValues: MonacoValues = {};
  #ground: Ground;

  constructor(container: HTMLElement, options: CodeEditorOptions) {
    registerThemes();
    defineSiteTheme(options.ground);
    applySyntaxColors(options.settings, options.ground);
    configureJavaScriptDiagnostics(options.settings.semanticDiagnostics);
    configureP5Types();
    if (options.jsonSchemas !== undefined) {
      jsonDefaults.setDiagnosticsOptions({
        ...jsonDefaults.diagnosticsOptions,
        schemas: [...options.jsonSchemas],
      });
    }

    this.#onFilesChanged = options.onFilesChanged;
    this.#onChange = options.onChange;
    this.#settings = options.settings;
    this.#ground = options.ground;

    const names = Object.keys(options.files);
    if (names.length === 0) {
      throw new Error("ファイルが 1 つもありません");
    }
    for (const name of names) {
      this.#models.set(
        name,
        this.#createModel(name, options.files[name] ?? "")
      );
    }

    const first = names[0] as string;
    this.#activeFile =
      options.activeFile !== undefined && this.#models.has(options.activeFile)
        ? options.activeFile
        : first;

    this.#editor = monaco.editor.create(container, {
      model: this.#models.get(this.#activeFile) ?? null,
      // 設定で変わる見た目はここでまとめて当てる。以下は変えられない固定値
      // (スケッチの上に重ねる以上、選べても困るだけのもの)。
      ...this.#options(),
      lineNumbersMinChars: 3,
      automaticLayout: true,
      padding: { top: CODE_PADDING_PX, bottom: CODE_PADDING_PX },
      lineDecorationsWidth: 10,
      // 括弧の色分けはここでは決まらない (エディタではなくモデルのオプション)。
      // 決めているのは settings/editor-options.ts の modelOptionsFor。
      overviewRulerLanes: 0,
      contextmenu: false,
    });

    // **書体を読み終えたら文字幅を測り直す。** Monaco は作った時点の書体で 1 文字の
    // 幅を測り、カーソルや選択の位置をその幅から計算する。既定の書体は Web フォント
    // (ADR 0048) なので、読み込みより先に作ると代わりの書体の幅が残り、文字と
    // カーソルがずれる。和文を打って subset が後から届いたときや、設定で書体を
    // 替えたときも同じなので、読み込みが終わるたびに測り直す。
    const remeasureFonts = () => monaco.editor.remeasureFonts();
    document.fonts.addEventListener("loadingdone", remeasureFonts);
    this.#disposables.push({
      dispose: () =>
        document.fonts.removeEventListener("loadingdone", remeasureFonts),
    });

    this.#disposables.push(
      this.#editor.onKeyDown((event) => {
        if (!isRunShortcut(event.browserEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        options.onRun();
      })
    );

    this.#disposables.push(registerShortcuts());

    this.#disposables.push(
      this.#editor.onDidChangeModelContent(() => this.#errors.sync())
    );

    if (this.#onChange !== undefined) {
      // **今付いているモデルの変更しか来ない。** 開いていないファイルへの書き込み
      // (`writeFile`) は自分で伝える。
      this.#disposables.push(
        this.#editor.onDidChangeModelContent(() => {
          this.#onChange?.(this.#activeFile);
        })
      );
    }

    // 言語サービスが知りようのない候補 (Issue #104 の段階 3・Issue #220・Issue #194) と、
    // 言語サービスの候補を引用符で出す仕組み (Issue #221)。**供給元を足すときはこの一覧に
    // 並べる** (登録の入口は completion-sources.ts)。Monaco への登録は言語単位の
    // グローバルなので、エディタと一緒に破棄する。
    this.#disposables.push(
      registerCompletionSources([
        loaderCompletionSource((model) => this.#loaderProjectFor(model)),
        htmlReferenceCompletionSource((model) => this.#loaderProjectFor(model)),
        stringLiteralCompletionSource(),
        snippetCompletionSource((model) => this.#scriptsFor(model)),
      ])
    );

    // 色の値の色見本とピッカー (Issue #193)。登録の入口は color-sources.ts で、
    // 補完と同じく言語単位のグローバルなので、エディタと一緒に破棄する。
    this.#disposables.push(
      registerColorSources([
        colorSwatchSource((model) => this.#scriptsFor(model)),
      ])
    );
  }

  /**
   * 見た目の設定を当て直す。
   *
   * タブ幅はエディタではなくモデルが持つので、開いていないファイルにも当てる
   * (後で開いたときだけ古い幅、という食い違いを作らない)。
   */
  applySettings(settings: EditorSettings): void {
    // 診断は言語サービス全体の設定で、変わったときだけ触る (触ると全ファイルを
    // 解析し直す)。
    if (settings.semanticDiagnostics !== this.#settings.semanticDiagnostics) {
      configureJavaScriptDiagnostics(settings.semanticDiagnostics);
    }
    const recolorBrackets =
      settings.bracketColors !== this.#settings.bracketColors;
    this.#settings = settings;
    applySyntaxColors(settings, this.#ground);
    this.#editor.updateOptions(this.#options());
    const modelOptions = modelOptionsFor(settings);
    for (const model of this.#models.values())
      model.updateOptions(modelOptions);
    // 括弧の色分けを変えても、Monaco は出ている行を描き直さない。空の印を付けて外し、描き直させる。
    if (recolorBrackets) {
      this.#editor
        .createDecorationsCollection([
          { range: new monaco.Range(1, 1, 1, 1), options: {} },
        ])
        .clear();
    }
  }

  /** パネルに無い設定 (settings/monaco-settings.ts) を当てる。書くのをやめた項目は、元の値に戻る。 */
  applyMonacoSettings(values: MonacoValues): void {
    const dropped = Object.keys(this.#monacoValues)
      .filter((key) => !(key in values))
      .map((key) => [key, undefined]);
    // 当てている間に、溜まっていた編集の知らせから `applySettings` が呼ばれることがある。先に覚える。
    this.#monacoValues = values;
    this.#editor.updateOptions(
      mergeOptions(
        monacoOptions(Object.fromEntries(dropped), MONACO_SETTINGS),
        this.#options()
      )
    );
  }

  /** 本人のスクリプトに渡すもの (custom/apply-custom.ts)。 */
  get forScripts() {
    return Object.freeze({ editor: this.#editor, monaco });
  }

  /** パネルの項目が、いちばん強い。 */
  #options(): monaco.editor.IEditorOptions &
    monaco.editor.IGlobalEditorOptions {
    return mergeOptions(
      MONACO_DEFAULTS,
      monacoOptions(this.#monacoValues, MONACO_SETTINGS),
      editorOptionsFor(this.#settings, this.#ground.scheme)
    );
  }

  /**
   * コードの欄の下端に重なるもの (出力) の高さ。最終行をその上までスクロールできるようにする。
   * 欄の大きさは変えないので、短いコードの見え方も、打っている行の位置も動かない (#1293)。
   */
  reserveBottom(overlapPx: number): void {
    if (overlapPx === this.#reservedBottom) return;
    this.#reservedBottom = overlapPx;
    this.#editor.updateOptions({
      padding: { top: CODE_PADDING_PX, bottom: CODE_PADDING_PX + overlapPx },
    });
  }

  /** サイトのテーマが変わった (ADR 1298)。Monaco は CSS 変数を読めないので当て直す。 */
  setGround(ground: Ground): void {
    this.#ground = ground;
    defineSiteTheme(ground);
    applySyntaxColors(this.#settings, ground);
    this.#editor.updateOptions({
      theme: editorOptionsFor(this.#settings, ground.scheme).theme,
    });
  }

  /** 資料を開くまで、検索とカーソル追従の処理を読み込まない。 */
  async loadReference(signal: AbortSignal) {
    const { loadReference } = await import("./p5-reference-panel");
    return loadReference(this.#editor, this.#models, signal);
  }

  /** いま開いているファイル。 */
  get activeFile(): string {
    return this.#activeFile;
  }

  /** ファイル名の一覧 (タブの並び順)。 */
  get fileNames(): readonly string[] {
    return [...this.#models.keys()];
  }

  /** ファイルを開く。未知のファイル名は無視する。 */
  open(fileName: string): void {
    const model = this.#models.get(fileName);
    if (model === undefined || fileName === this.#activeFile) return;

    const state = this.#editor.saveViewState();
    if (state !== null) this.#viewStates.set(this.#activeFile, state);

    this.#activeFile = fileName;
    this.#editor.setModel(model);

    const restored = this.#viewStates.get(fileName);
    if (restored !== undefined) this.#editor.restoreViewState(restored);

    this.#onFilesChanged?.(this.fileNames, this.#activeFile);
  }

  /**
   * ファイルを追加して開く。名前の妥当性は呼び出し側 (file-actions) が済ませる前提で、
   * ここでは構成を壊す重複だけを拒む。
   */
  addFile(fileName: string, content = ""): void {
    if (this.#models.has(fileName)) {
      throw new Error(`${fileName} は既にあります`);
    }
    this.#models.set(fileName, this.#createModel(fileName, content));
    this.#activeFile = fileName;
    this.#editor.setModel(this.#models.get(fileName) ?? null);
    this.#onFilesChanged?.(this.fileNames, this.#activeFile);
  }

  /**
   * ファイル 1 つの中身を書き換える。無ければ足す (Phase 3-4)。
   *
   * `addFile` と違って**開いているファイルは動かさない**。これを使うのは
   * アセットパネルのように**機械が書くファイル** (`assets.json`) で、書くたびに
   * タブが JSON へ飛ぶと、書いていたコードが見えなくなる。
   *
   * 既にあるファイルは `setValue` で丸ごと差し替える。そのファイルの undo 履歴は
   * 切れるが、機械が書いた 1 件の追加を**半分だけ戻せる**方が困る (戻した形が
   * マニフェストとして読めるとは限らない)。
   */
  writeFile(fileName: string, content: string): void {
    const model = this.#models.get(fileName);
    if (model !== undefined) {
      if (model.getValue() === content) return;
      model.setValue(content);
      // **開いていないファイルの変更はエディタのイベントに来ない**
      // (`onDidChangeModelContent` が見るのは今付いているモデルだけ)。伝え損ねると
      // 下書きにも Gist にも書かれないまま、画面のアセットだけが増える。
      if (fileName !== this.#activeFile) this.#onChange?.(fileName);
      return;
    }

    this.#models.set(fileName, this.#createModel(fileName, content));
    this.#onFilesChanged?.(this.fileNames, this.#activeFile);
  }

  /**
   * ファイル 1 つを、違う所だけ書き換える。無ければ足す。`writeFile` と違い、undo の履歴とカーソルを
   * 残す。人も手で書くファイル (`editor.json`) を、パネルから直すときに使う。
   */
  rewriteFile(fileName: string, content: string): void {
    const model = this.#models.get(fileName);
    if (model === undefined) {
      this.writeFile(fileName, content);
      return;
    }
    const before = model.getValue();
    if (before === content) return;
    const shorter = Math.min(before.length, content.length);
    let start = 0;
    while (start < shorter && before[start] === content[start]) start += 1;
    let tail = 0;
    while (
      tail < shorter - start &&
      before.at(-1 - tail) === content.at(-1 - tail)
    )
      tail += 1;
    model.pushEditOperations(
      null,
      [
        {
          range: monaco.Range.fromPositions(
            model.getPositionAt(start),
            model.getPositionAt(before.length - tail)
          ),
          text: content.slice(start, content.length - tail),
        },
      ],
      () => null
    );
    if (fileName !== this.#activeFile) this.#onChange?.(fileName);
  }

  /** ファイルを削除する。開いていたら隣のファイルへ移る。 */
  removeFile(fileName: string): void {
    const model = this.#models.get(fileName);
    if (model === undefined) return;

    const nextFile = nextActiveFile(this.fileNames, fileName);
    if (nextFile === null) {
      throw new Error("最後のファイルは削除できません");
    }

    const wasActive = fileName === this.#activeFile;
    // setModel より先に破棄すると、破棄済みモデルを指した一瞬が生まれる。
    if (wasActive) {
      this.#activeFile = nextFile;
      this.#editor.setModel(this.#models.get(nextFile) ?? null);
      const restored = this.#viewStates.get(nextFile);
      if (restored !== undefined) this.#editor.restoreViewState(restored);
    }

    this.#models.delete(fileName);
    this.#viewStates.delete(fileName);
    model.dispose();

    this.#onFilesChanged?.(this.fileNames, this.#activeFile);
  }

  /**
   * ファイルの名前を変える。並び順は変わらない。
   *
   * Monaco のモデル URI は後から変えられないので、内容を移した新しいモデルに
   * 差し替える。**undo 履歴はここで切れる** (カーソル位置は引き継ぐ)。URI に
   * ファイル名を残すのは、拡張子を手掛かりにする言語サービスのため。
   */
  renameFile(fileName: string, newName: string): void {
    const model = this.#models.get(fileName);
    if (model === undefined || fileName === newName) return;
    if (this.#models.has(newName)) {
      throw new Error(`${newName} は既にあります`);
    }

    const wasActive = fileName === this.#activeFile;
    const state = wasActive
      ? this.#editor.saveViewState()
      : (this.#viewStates.get(fileName) ?? null);

    const renamed = this.#createModel(newName, model.getValue());

    // Map は挿入順しか持たないため、並びを保つには作り直すしかない。
    const entries = [...this.#models].map(
      ([name, current]): [string, monaco.editor.ITextModel] =>
        name === fileName ? [newName, renamed] : [name, current]
    );
    this.#models.clear();
    for (const [name, current] of entries) this.#models.set(name, current);

    this.#viewStates.delete(fileName);
    if (state !== null) this.#viewStates.set(newName, state);

    if (wasActive) {
      this.#activeFile = newName;
      this.#editor.setModel(renamed);
      if (state !== null) this.#editor.restoreViewState(state);
    }
    model.dispose();

    this.#onFilesChanged?.(this.fileNames, this.#activeFile);
  }

  /**
   * ファイル構成をまるごと差し替える (ドラフトの破棄・Phase 2 の作品読み込み)。
   *
   * **undo 履歴とカーソル位置は捨てる**。差し替え前の内容へ undo で戻れると、
   * 「破棄したはずのものが混ざる」ことになる。
   */
  setFiles(files: SketchFiles, activeFile?: string): void {
    const names = Object.keys(files);
    if (names.length === 0) {
      throw new Error("ファイルが 1 つもありません");
    }

    // 表示中のモデルを破棄する前に外す。付けたまま捨てると、破棄済みモデルを
    // 指した一瞬が生まれる。
    this.#editor.setModel(null);
    for (const model of this.#models.values()) model.dispose();
    this.#models.clear();
    this.#viewStates.clear();

    for (const name of names) {
      this.#models.set(name, this.#createModel(name, files[name] ?? ""));
    }
    this.#activeFile =
      activeFile !== undefined && this.#models.has(activeFile)
        ? activeFile
        : (names[0] as string);
    this.#editor.setModel(this.#models.get(this.#activeFile) ?? null);

    this.#onFilesChanged?.(this.fileNames, this.#activeFile);
  }

  /** 現在の編集内容。 */
  getFiles(): SketchFiles {
    const files: Record<string, string> = {};
    for (const [name, model] of this.#models) {
      files[name] = model.getValue();
    }
    return files;
  }

  /**
   * JavaScript のファイルに構文エラーがあるか (#959)。作者に見える赤線と同じ言語サービスの
   * 構文診断を、**呼んだ時点の中身**で訊く。赤線 (マーカー) は打鍵の少し後に描き直されるので、
   * 打ってすぐ実行したときは古いことがある。
   *
   * 分からないときは false (今までどおり保存する側に倒す)。言語サービスが答えられない、
   * 訊いている間に中身が書き換わった (答えが実行した中身の話ではなくなった) とき。
   * HTML の中に直接書いた `<script>` は見ない。
   */
  async hasSyntaxError(): Promise<boolean> {
    const models = [...this.#models.values()].filter(
      (model) => model.getLanguageId() === "javascript"
    );
    if (models.length === 0) return false;
    const versions = models.map((model) => model.getVersionId());
    const unchanged = () =>
      models.every(
        (model, index) =>
          !model.isDisposed() && model.getVersionId() === versions[index]
      );
    try {
      const getWorker = await getJavaScriptWorker();
      for (const model of models) {
        if (!unchanged()) return false;
        const worker = await getWorker(model.uri);
        // 型は `any` (アダプタの宣言のまま)。使う分だけを型で受ける。
        const diagnostics = (await worker.getSyntacticDiagnostics(
          model.uri.toString()
        )) as readonly { readonly category?: number }[];
        if (!unchanged()) return false;
        // 1 は `DiagnosticCategory.Error`。構文の診断は誤りだけのはずだが、念のため絞る。
        if (diagnostics.some((diagnostic) => diagnostic.category === 1)) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /** この中身で実行した。前の実行のエラーの印を消し、これから届く行番号の基準にする (#1294)。 */
  noteRun(files: SketchFiles): void {
    this.#errors.start(files);
  }

  /** エラーの起きた行に印を付ける。カーソルは動かさない。実在しない場所なら false。 */
  markError(location: ConsoleErrorLocation): boolean {
    return this.#errors.mark(location);
  }

  /** エラーの起きた行を開き、カーソルを移す。 */
  revealError(location: ConsoleErrorLocation): void {
    const position = this.#errors.resolve(location);
    if (position === null) return;
    this.open(location.file);
    this.#editor.setPosition(position);
    this.#editor.revealPositionInCenterIfOutsideViewport(position);
    this.#editor.focus();
  }

  /** ファイルを開き、その行へカーソルを移す。 */
  revealLine(fileName: string, lineNumber: number): void {
    this.open(fileName);
    this.#editor.setPosition({ lineNumber, column: 1 });
    this.#editor.revealLineInCenterIfOutsideViewport(lineNumber);
    this.#editor.focus();
  }

  /** 開いているファイルを整形できるか (言語が対応していて、書き換えられる)。 */
  get formattable(): boolean {
    return (
      FORMATTABLE.has(resolveLanguage(this.#activeFile)) &&
      !this.#editor.getOption(monaco.editor.EditorOption.readOnly)
    );
  }

  /** 開いているファイルを整形する (#1297)。1 回の取り消しで戻る。 */
  async format(): Promise<void> {
    this.#editor.focus();
    await this.#editor.getAction("editor.action.formatDocument")?.run();
  }

  focus(): void {
    this.#editor.focus();
  }

  /** 開いているファイルの末尾にカーソルを置く。書き出しを用意したファイルを開いたときに使う。 */
  focusEnd(): void {
    const model = this.#editor.getModel();
    if (model !== null) {
      this.#editor.setPosition(model.getFullModelRange().getEndPosition());
    }
    this.#editor.focus();
  }

  /**
   * 書き換えを止める / 戻す (ADR 0026 の凍結)。
   *
   * 読むこと・選ぶこと・写すことはできる。打とうとすると Monaco が `message` を出す。
   * `applySettings` の `updateOptions` はここで決めた値に触れない (渡すキーだけを
   * 書き換える) ので、設定を変えても読み取り専用は外れない。
   */
  setReadOnly(readOnly: boolean, message?: string): void {
    this.#editor.updateOptions({
      readOnly,
      readOnlyMessage:
        readOnly && message !== undefined ? { value: message } : undefined,
    });
  }

  dispose(): void {
    for (const disposable of this.#disposables) disposable.dispose();
    this.#editor.dispose();
    for (const model of this.#models.values()) model.dispose();
    this.#models.clear();
    this.#viewStates.clear();
  }

  /**
   * 読み込み関数の補完と index.html の `src` / `href` の補完に渡す、作品の今の姿
   * (loader-completion-source.ts・html-reference-completion-source.ts)。
   *
   * 訊かれるたびにモデルから読む。アセットの一覧の正本は `assets.json` のモデル
   * そのもので (assets/manifest-edit.ts)、コピーを持つと、パネルからの追加・削除や
   * 手での書き換えに遅れる。
   *
   * 補完の登録は言語単位のグローバルなので、**このエディタのものではないモデル**
   * についても訊かれる。そのときは答えない (null)。
   */
  #loaderProjectFor(model: monaco.editor.ITextModel): LoaderProject | null {
    if (![...this.#models.values()].includes(model)) return null;

    return {
      fileNames: this.fileNames,
      manifest: this.#models.get(ASSET_MANIFEST_FILE)?.getValue() ?? null,
    };
  }

  /**
   * スニペットの補完と色見本に渡す、作品の JavaScript の中身
   * (snippet-completion-source.ts・color-swatch-source.ts)。
   *
   * p5 が呼ぶ関数 (`draw` など) が既に書かれているかは、書いているファイルだけでは
   * 決まらない (別のファイルに書いてあっても、グローバルには 1 つ)。コピーを持たず、
   * 訊かれるたびに全部のモデルから読む。
   *
   * `#loaderProjectFor` と同じく、このエディタのものではないモデルには答えない。
   */
  #scriptsFor(model: monaco.editor.ITextModel): readonly string[] | null {
    const models = [...this.#models.values()];
    if (!models.includes(model)) return null;

    return models
      .filter((candidate) => candidate.getLanguageId() === "javascript")
      .map((candidate) => candidate.getValue());
  }

  #createModel(fileName: string, content: string): monaco.editor.ITextModel {
    const uri = monaco.Uri.from({
      scheme: MODEL_SCHEME,
      authority: MODEL_AUTHORITY,
      path: `/${fileName}`,
    });
    // Monaco のモデルはグローバルに生きるため、同じ URI が残っていると
    // createModel が失敗する。エディタを作り直したとき (HMR など) の取り残し。
    monaco.editor.getModel(uri)?.dispose();

    const model = monaco.editor.createModel(
      content,
      resolveLanguage(fileName),
      uri
    );
    model.updateOptions(modelOptionsFor(this.#settings));
    return model;
  }
}
