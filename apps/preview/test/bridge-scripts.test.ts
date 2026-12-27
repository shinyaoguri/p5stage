import { describe, expect, it } from "vitest";

import type { LocalizedLanguage } from "@p5stage/shared";
import { SHORTCUT_CASES } from "../../../packages/shared/test/shortcut-cases";
import {
  activityBridgeScript,
  consoleBridgeScript,
  fileLoaderBridgeScript,
  mediaUseBridgeScript,
  networkBridgeScript,
  modelFormatNoticeScript,
  permissionBridgeScript,
  projectionBridgeScript,
  serializeForScript,
  shortcutBridgeScript,
} from "../client/src/bridge-scripts";
import { runnerLanguage } from "../client/src/language";

/**
 * `<script>…</script>` で包んだブリッジから中身を取り出す。正規表現で剥がさず、包みが
 * 想定どおりかを確かめてから切り出す (包みの形が変われば、ここで落ちて気付ける)。
 */
function scriptBody(html: string): string {
  const open = "<script>";
  const close = "</script>";
  expect(html.startsWith(open)).toBe(true);
  expect(html.endsWith(close)).toBe(true);
  return html.slice(open.length, -close.length);
}

describe("serializeForScript", () => {
  it("script タグを閉じる文字列を無害化する", () => {
    const serialized = serializeForScript({
      "a.js": "</script><script>evil()",
    });
    expect(serialized).not.toContain("</script>");
    expect(JSON.parse(serialized)).toEqual({
      "a.js": "</script><script>evil()",
    });
  });

  it("JS の行終端として解釈される区切り文字を潰す", () => {
    const separators =
      String.fromCharCode(0x2028) + String.fromCharCode(0x2029);
    const serialized = serializeForScript(separators);
    expect(serialized).not.toContain(String.fromCharCode(0x2028));
    expect(serialized).not.toContain(String.fromCharCode(0x2029));
    expect(JSON.parse(serialized)).toBe(separators);
  });
});

describe("consoleBridgeScript", () => {
  it("転送先オリジンを埋め込む", () => {
    expect(consoleBridgeScript("https://preview.example")).toContain(
      '"https://preview.example"'
    );
  });

  it("転送先に * を使わない", () => {
    expect(consoleBridgeScript("https://preview.example")).not.toContain('"*"');
  });

  it("loadModel の形式の知らせを続けて差し込む (#623)", () => {
    expect(consoleBridgeScript("https://preview.example")).toContain(
      modelFormatNoticeScript()
    );
  });
});

/**
 * 要素の読み込み失敗の知らせ (#619 / #935)。実ブラウザでは e2e/split-files.spec.ts が見る。
 * ここでは注入するスクリプトをそのまま走らせる。中身はテンプレートリテラルで組み立てた
 * 文字列なので、エスケープの書き漏れ (`\b` がバックスペースになるなど) は字面を見る
 * テストでは分からない。
 */
describe("consoleBridgeScript (実行)", () => {
  type Listener = (event: unknown) => void;
  const TARGET = "https://preview.example";

  /** 続けて差し込む loadModel の知らせ (#623) を外し、コンソールの橋渡しの中身だけにする。 */
  function bridgeBody(language: LocalizedLanguage): string {
    const html = consoleBridgeScript(TARGET, language);
    const notice = modelFormatNoticeScript(language);
    expect(html.endsWith(notice)).toBe(true);
    return scriptBody(html.slice(0, -notice.length).trimEnd());
  }

  function runBridge(language: LocalizedLanguage = "ja") {
    const listeners: { type: string; listener: Listener; capture: boolean }[] =
      [];
    const posted: { level: unknown; message: unknown; target: string }[] = [];
    const errors: unknown[] = [];
    const win = {
      addEventListener(type: string, listener: Listener, capture?: boolean) {
        listeners.push({ type, listener, capture: capture === true });
      },
      parent: {
        postMessage(
          message: { level: unknown; message: unknown; error?: unknown },
          target: string
        ) {
          errors.push(message.error);
          posted.push({
            level: message.level,
            message: message.message,
            target,
          });
        },
      },
    };
    const quiet = () => undefined;
    const console = {
      log: quiet as (...args: unknown[]) => void,
      info: quiet,
      warn: quiet,
      error: quiet as (...args: unknown[]) => void,
      debug: quiet,
    };
    new Function("window", "console", bridgeBody(language))(win, console);
    const dispatch = (type: string, event: unknown) => {
      for (const entry of listeners) {
        if (entry.type === type && !entry.capture) entry.listener(event);
      }
    };
    // 要素の読み込み失敗の error は泡立たず、window には捕捉段でしか届かない。
    const failToLoad = (target: unknown) => {
      for (const { type, listener, capture } of listeners) {
        if (type === "error" && capture) listener({ target });
      }
    };
    return { posted, errors, console, dispatch, failToLoad };
  }

  /** 読み込みに失敗した要素の代わり。属性はプロパティからも読める。 */
  function element(tagName: string, attributes: Record<string, string>) {
    return {
      tagName,
      ...attributes,
      getAttribute: (name: string) => attributes[name] ?? null,
    };
  }

  const error = (message: string) => ({
    level: "error",
    message,
    target: TARGET,
  });

  it("読み込めなかったスタイルシートをコンソールへ出す (#935)", () => {
    for (const rel of ["stylesheet", "alternate stylesheet", "StyleSheet"]) {
      const { posted, failToLoad } = runBridge();
      failToLoad(element("LINK", { rel, href: "missing.css" }));
      expect(posted, rel).toEqual([
        error("スタイルシートを読み込めませんでした: missing.css"),
      ]);
    }
  });

  it("スタイルシートでない link の失敗は出さない", () => {
    for (const rel of ["icon", "preload", ""]) {
      const { posted, failToLoad } = runBridge();
      failToLoad(element("LINK", { rel, href: "missing.png" }));
      expect(posted, rel).toEqual([]);
    }
  });

  it("読み込めなかったスクリプトと module をコンソールへ出す (#619)", () => {
    const { posted, failToLoad } = runBridge();
    failToLoad(element("SCRIPT", { src: "a.js" }));
    failToLoad(element("SCRIPT", { type: "module", src: "main.js" }));
    failToLoad(element("SCRIPT", { type: "module" }));
    // src の無い普通の script は読み込みに失敗しない (構文の誤りは別の聞き手が出す)。
    failToLoad(element("SCRIPT", {}));
    expect(posted).toEqual([
      error("スクリプトを読み込めませんでした: a.js"),
      error(
        "スクリプトを読み込めませんでした: main.js (このファイルか、ここから import しているファイルが見つかりません)"
      ),
      error(
        "module を読み込めませんでした (import しているファイルが見つかりません)"
      ),
    ]);
  });

  it("エラーの要点を、全文とは別に添える (#1294)", () => {
    const { posted, errors, console, dispatch } = runBridge();
    const reason = new ReferenceError("radiuss is not defined");
    reason.stack =
      "ReferenceError: radiuss is not defined\n    at draw (u:7:11)";
    const summary = "ReferenceError: radiuss is not defined";
    const nowhere = { url: "", line: 0, column: 0 };

    dispatch("unhandledrejection", { reason });
    dispatch("error", {
      message: `Uncaught ${summary}`,
      error: reason,
      filename: "u",
      lineno: 7,
      colno: 11,
    });
    console.error(reason);
    // Error 以外を投げたもの。
    dispatch("unhandledrejection", { reason: "nope" });
    dispatch("error", { message: "Uncaught nope", error: "nope", lineno: 2 });
    // 作者が文を添えたものは、書いたとおりに出す。
    console.error("failed", reason);

    expect(posted.map(({ message }) => message)).toEqual([
      `Unhandled promise rejection: ${reason.stack}`,
      reason.stack,
      reason.stack,
      "Unhandled promise rejection: nope",
      "Uncaught nope (line 2)",
      `failed ${reason.stack}`,
    ]);
    expect(errors).toEqual([
      { summary, stack: reason.stack, ...nowhere },
      { summary, stack: reason.stack, url: "u", line: 7, column: 11 },
      { summary, stack: reason.stack, ...nowhere },
      { summary: "nope", stack: "", ...nowhere },
      { summary: "nope", stack: "", ...nowhere, line: 2 },
      undefined,
    ]);
  });

  it("本体が英語の画面なら、読み込みの失敗も英語で出す (#1312)", () => {
    const { posted, failToLoad } = runBridge(runnerLanguage("#en"));
    failToLoad(element("SCRIPT", { src: "a.js" }));
    failToLoad(element("LINK", { rel: "stylesheet", href: "a.css" }));
    expect(posted).toEqual([
      error("Couldn't load the script: a.js"),
      error("Couldn't load the stylesheet: a.css"),
    ]);
    expect(runnerLanguage("")).toBe("ja");
  });
});

/**
 * 組み立てたスクリプトに制御文字が混ざっていない (#935)。
 *
 * テンプレートリテラルの中の `\b` はバックスペースになる (正規表現の語の境界は `\\b` と書く)。
 * `\d` `\s` `\.` のような意味の無いエスケープは lint (no-useless-escape) が止めるが、
 * `\b` `\f` `\v` `\0` は文字列のエスケープとして正しいので止まらない。タブと改行の他に
 * スクリプトへ制御文字を書く理由は無いので、混ざっていたら書き漏れとみなす。
 */
describe("組み立てたスクリプトの文字", () => {
  const TARGET = "https://preview.example";
  const scripts: Record<string, string> = {
    consoleBridgeScript: consoleBridgeScript(TARGET),
    modelFormatNoticeScript: modelFormatNoticeScript(),
    fileLoaderBridgeScript: fileLoaderBridgeScript({
      "https://preview.example/runner/data.json":
        "blob:https://preview.example/1",
    }),
    shortcutBridgeScript: shortcutBridgeScript(TARGET, true),
    activityBridgeScript: activityBridgeScript(TARGET, 500),
    permissionBridgeScript: permissionBridgeScript(TARGET),
    mediaUseBridgeScript: mediaUseBridgeScript(TARGET),
  };

  /** タブと改行以外の制御文字を、見つけた場所の前後と一緒に挙げる。 */
  function controlCharacters(script: string): string[] {
    const found: string[] = [];
    for (let index = 0; index < script.length; index += 1) {
      const code = script.charCodeAt(index);
      if (code === 0x09 || code === 0x0a) continue;
      if (code < 0x20 || code === 0x7f) {
        const hex = code.toString(16).padStart(4, "0").toUpperCase();
        const around = script.slice(Math.max(0, index - 20), index + 20);
        found.push(`U+${hex}: ${JSON.stringify(around)}`);
      }
    }
    return found;
  }

  for (const [name, script] of Object.entries(scripts)) {
    it(`${name} にタブと改行の他の制御文字が無い`, () => {
      expect(controlCharacters(script)).toEqual([]);
    });
  }
});

/**
 * glTF / GLB の知らせ (#623)。実物の p5 で出ることは e2e/asset-sketch.spec.ts が見る。
 * ここでは注入するスクリプトをそのまま走らせ、包み方と、作品の動きを変えないことを見る。
 */
describe("modelFormatNoticeScript (実行)", () => {
  type LoadModel = (this: unknown, ...args: unknown[]) => unknown;

  function runBridge() {
    const listeners: { target: string; type: string; run: () => void }[] = [];
    const warnings: string[] = [];
    const listen =
      (target: string) =>
      (type: string, run: () => void): void => {
        listeners.push({ target, type, run });
      };
    const win: { p5?: unknown; addEventListener: unknown } = {
      addEventListener: listen("window"),
    };
    new Function(
      "window",
      "document",
      "console",
      scriptBody(modelFormatNoticeScript())
    )(
      win,
      { addEventListener: listen("document") },
      { warn: (message: string) => warnings.push(message) }
    );
    const fire = (target: string, type: string) => {
      for (const listener of listeners) {
        if (listener.target === target && listener.type === type)
          listener.run();
      }
    };
    return {
      win,
      warnings,
      scriptLoaded: () => fire("document", "load"),
      windowLoaded: () => fire("window", "load"),
      p5Ready: () => fire("window", "p5Ready"),
    };
  }

  /** `loadModel` の呼ばれ方を覚える p5 の代わり。 */
  function createP5() {
    const calls: { self: unknown; args: unknown[] }[] = [];
    const result = Promise.resolve("geometry");
    class P5 {
      declare loadModel: LoadModel;
    }
    P5.prototype.loadModel = function (this: unknown, ...args: unknown[]) {
      calls.push({ self: this, args });
      return result;
    };
    return { P5, calls, result };
  }

  it("glTF / GLB を渡すと、形式と渡した名前を挙げて警告する", () => {
    const bridge = runBridge();
    const { P5 } = createP5();
    bridge.win.p5 = P5;
    bridge.scriptLoaded();

    const sketch = new P5();
    const paths = ["a.glb", "a.gltf", "A.GLB", "a.glb?v=1", "a.gltf#x"];
    for (const path of paths) sketch.loadModel(path);

    expect(bridge.warnings).toHaveLength(paths.length);
    paths.forEach((path, index) => {
      expect(bridge.warnings[index]).toContain("glTF");
      expect(bridge.warnings[index]).toContain(path);
    });
  });

  it("読める形式・文字列でない値では警告しない", () => {
    const bridge = runBridge();
    const { P5, calls } = createP5();
    bridge.win.p5 = P5;
    bridge.scriptLoaded();

    const sketch = new P5();
    const inputs = ["a.obj", "a.stl", "glb", "a.obj?from=a.glb", undefined, {}];
    for (const input of inputs) sketch.loadModel(input);

    expect(bridge.warnings).toEqual([]);
    expect(calls).toHaveLength(inputs.length);
  });

  it("元の loadModel を同じ this と引数で呼び、結果をそのまま返す", () => {
    const bridge = runBridge();
    const { P5, calls, result } = createP5();
    bridge.win.p5 = P5;
    bridge.scriptLoaded();

    const sketch = new P5();
    const done = () => undefined;
    expect(sketch.loadModel("a.glb", true, done)).toBe(result);
    expect(calls).toEqual([{ self: sketch, args: ["a.glb", true, done] }]);
    expect(calls[0]!.self).toBe(sketch);
  });

  it("p5 がどの順で現れても包み、二重には包まない", () => {
    for (const arrive of ["scriptLoaded", "windowLoaded", "p5Ready"] as const) {
      const bridge = runBridge();
      // p5 より前に読み込まれた別のスクリプト。
      bridge.scriptLoaded();
      const { P5 } = createP5();
      bridge.win.p5 = P5;
      bridge[arrive]();
      new P5().loadModel("a.glb");
      expect(bridge.warnings, arrive).toHaveLength(1);

      bridge.scriptLoaded();
      bridge.windowLoaded();
      bridge.p5Ready();
      new P5().loadModel("a.glb");
      expect(bridge.warnings, arrive).toHaveLength(2);
    }
  });

  it("包んだ後に作品やアドオンが置き換えた loadModel には触らない", () => {
    const bridge = runBridge();
    const { P5 } = createP5();
    bridge.win.p5 = P5;
    bridge.scriptLoaded();

    // glTF を読めるアドオンが prototype を上書きした形。
    const addon: LoadModel = () => "gltf";
    P5.prototype.loadModel = addon;
    bridge.scriptLoaded();
    bridge.windowLoaded();

    expect(P5.prototype.loadModel).toBe(addon);
    expect(new P5().loadModel("a.glb")).toBe("gltf");
    expect(bridge.warnings).toEqual([]);
  });

  it("p5 を使わない作品の window には何も足さない", () => {
    const bridge = runBridge();
    const before = Object.keys(bridge.win);
    bridge.scriptLoaded();
    bridge.windowLoaded();
    expect(Object.keys(bridge.win)).toEqual(before);

    // `id="p5"` の要素は window.p5 として見える。p5 と取り違えない。
    const element = { loadModel: () => undefined };
    bridge.win.p5 = element;
    expect(() => bridge.scriptLoaded()).not.toThrow();
    expect(bridge.win.p5).toBe(element);
  });
});

describe("fileLoaderBridgeScript", () => {
  it("対応表を埋め込む", () => {
    const script = fileLoaderBridgeScript({
      "https://preview.example/runner/data.json":
        "blob:https://preview.example/1",
    });
    expect(script).toContain("blob:https://preview.example/1");
  });

  it("p5 の翻訳ファイルには、表に無ければ空の翻訳で答える (#229)", () => {
    // 振る舞いは e2e/p5-translations.spec.ts が実ブラウザで見る。ここでは
    // 判定の材料 (ブラウザの言語と文書の基準 URL) と答えの形を取り違えていないかだけ。
    const script = fileLoaderBridgeScript({});
    expect(script).toContain(
      'new URL(navigator.language + ".json", document.baseURI)'
    );
    expect(script).toContain('new Response("{}"');
  });

  it("対応表の内容が script タグを閉じない", () => {
    const script = fileLoaderBridgeScript({
      "https://preview.example/runner/</script>": "blob:x",
    });
    expect(script.indexOf("</script>")).toBe(script.lastIndexOf("</script>"));
  });
});

/**
 * 差し替えが**実際に効くか**を、注入するスクリプトをそのまま走らせて確かめる。
 *
 * 中身は「script タグの文字列」なので、含まれる字面を見るテストでは
 * 「fetch は直したが img は直っていない」を見逃す。ブラウザの代わりに最小の
 * 差し替え先 (window / document / 各 prototype) を与えて動かす。
 */
describe("fileLoaderBridgeScript (実行)", () => {
  const BASE = "https://preview.example/runner/";
  const MAPPED = "https://assets.example/a/abc/cat.png";

  /** `src` を素直に覚えるだけの prototype。差し替えの土台になる。 */
  function createElementClass(): new () => { src: string } {
    class FakeElement {
      declare _src: string;
    }
    Object.defineProperty(FakeElement.prototype, "src", {
      configurable: true,
      enumerable: true,
      get(this: { _src?: string }) {
        return this._src ?? "";
      },
      set(this: { _src?: string }, value: string) {
        this._src = value;
      },
    });
    return FakeElement as unknown as new () => { src: string };
  }

  interface Sandbox {
    readonly image: { src: string };
    /** setAttribute で書き込まれた属性。 */
    readonly attributes: Record<string, string>;
    readonly fetched: string[];
    readonly opened: string[];
  }

  /** ブリッジを走らせた後の差し替え先を返す。 */
  function runBridge(urls: Record<string, string>): Sandbox {
    const body = scriptBody(fileLoaderBridgeScript(urls));

    const fetched: string[] = [];
    const opened: string[] = [];

    const ImageElement = createElementClass();
    const MediaElement = createElementClass();
    const SourceElement = createElementClass();

    class FakeXhr {
      open(_method: string, url: string): void {
        opened.push(url);
      }
    }

    const attributes: Record<string, string> = {};
    class FakeNode {
      setAttribute(name: string, value: string): void {
        attributes[name] = value;
      }
    }

    const win = {
      fetch: (input: string) => {
        fetched.push(input);
        return Promise.resolve(null);
      },
      HTMLImageElement: ImageElement,
      HTMLMediaElement: MediaElement,
      HTMLSourceElement: SourceElement,
    };

    new Function(
      "window",
      "document",
      "XMLHttpRequest",
      "Element",
      "HTMLImageElement",
      "HTMLMediaElement",
      "HTMLSourceElement",
      body
    )(
      win,
      { baseURI: BASE },
      FakeXhr,
      FakeNode,
      ImageElement,
      MediaElement,
      SourceElement
    );

    const image = new ImageElement();
    const element = new FakeNode();
    const xhr = new FakeXhr();

    void win.fetch("cat.png");
    void win.fetch("other.png");
    xhr.open("GET", "cat.png");
    image.src = "cat.png";
    element.setAttribute("src", "cat.png");
    element.setAttribute("alt", "cat.png");

    return { image, attributes, fetched, opened };
  }

  const sandbox = (): Sandbox => runBridge({ [`${BASE}cat.png`]: MAPPED });

  it("fetch の宛先を振り替える", () => {
    expect(sandbox().fetched).toEqual([MAPPED, "other.png"]);
  });

  it("XMLHttpRequest の宛先を振り替える", () => {
    expect(sandbox().opened).toEqual([MAPPED]);
  });

  // p5 1.x の loadImage は GIF 判定の fetch の後、img.src に元のパスを渡す。
  // ここが効かないと画像が読めない (ADR 0014)。
  it("img.src の代入を振り替える", () => {
    expect(sandbox().image.src).toBe(MAPPED);
  });

  it("setAttribute の src を振り替え、他の属性は触らない", () => {
    const { attributes } = sandbox();
    expect(attributes.src).toBe(MAPPED);
    expect(attributes.alt).toBe("cat.png");
  });

  it("表に無い参照はそのまま通す", () => {
    const { image, fetched } = runBridge({});
    expect(image.src).toBe("cat.png");
    expect(fetched).toEqual(["cat.png", "other.png"]);
  });
});

/**
 * ショートカットの中継 (#178 / ADR 0031) を、注入するスクリプトをそのまま走らせて確かめる。
 *
 * 判定の規則は `@p5stage/shared` の `shortcutAction` を文字列の中へ書き写したもの。
 * **同じ表**で見て、片方だけ直ることを防ぐ。
 */
describe("shortcutBridgeScript (実行)", () => {
  type Listener = (event: unknown) => void;

  function runBridge(relaySave = true) {
    const body = scriptBody(
      shortcutBridgeScript("https://preview.example", relaySave)
    );
    const listeners: { type: string; listener: Listener; capture: boolean }[] =
      [];
    const posted: { message: unknown; target: string }[] = [];
    const win = {
      addEventListener(type: string, listener: Listener, capture: boolean) {
        listeners.push({ type, listener, capture });
      },
      parent: {
        postMessage(message: unknown, target: string) {
          posted.push({ message, target });
        },
      },
    };
    new Function("window", body)(win);
    return { listeners, posted };
  }

  /** ⌘S を 1 回押す。 */
  function pressSave(relaySave: boolean, repeat: boolean) {
    const { listeners, posted } = runBridge(relaySave);
    let prevented = false;
    listeners[0]!.listener({
      key: "s",
      code: "KeyS",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      keyCode: 83,
      repeat,
      preventDefault: () => {
        prevented = true;
      },
      stopImmediatePropagation: () => {},
    });
    return { posted, prevented };
  }

  it("保存を中継しない所では、⌘S を作品とブラウザに残す (#1296)", () => {
    expect(pressSave(false, false)).toEqual({ posted: [], prevented: false });
  });

  it("⌘S の押しっぱなしは、ブラウザの保存だけ止めて送らない (#1296)", () => {
    expect(pressSave(true, true)).toEqual({ posted: [], prevented: true });
  });

  it("window の捕捉段で keydown を聞く (スケッチのリスナより先に)", () => {
    const { listeners } = runBridge();
    expect(listeners).toHaveLength(1);
    expect(listeners[0]).toMatchObject({ type: "keydown", capture: true });
  });

  for (const { name, event, expected } of SHORTCUT_CASES) {
    it(name, () => {
      const { listeners, posted } = runBridge();
      let prevented = false;
      let stopped = false;
      listeners[0]!.listener({
        ...event,
        preventDefault: () => {
          prevented = true;
        },
        stopImmediatePropagation: () => {
          stopped = true;
        },
      });

      if (expected === null) {
        // ショートカットでないキーはそのままスケッチへ届く。
        expect(posted).toEqual([]);
        expect(prevented).toBe(false);
        expect(stopped).toBe(false);
        return;
      }
      expect(posted).toEqual([
        {
          message: {
            source: "p5stage-sketch",
            kind: "shortcut",
            action: expected,
          },
          target: "https://preview.example",
        },
      ]);
      expect(prevented).toBe(true);
      expect(stopped).toBe(true);
    });
  }
});

/**
 * 見る人の手の知らせ (#505)。注入するスクリプトをそのまま走らせ、時計を差し替えて確かめる。
 */
describe("activityBridgeScript (実行)", () => {
  type Listener = (event: unknown) => void;

  function runBridge(intervalMs = 500) {
    const body = scriptBody(
      activityBridgeScript("https://preview.example", intervalMs)
    );
    const listeners = new Map<
      string,
      { listener: Listener; options: unknown }
    >();
    const posted: { message: unknown; target: string }[] = [];
    let now = 10_000;
    const win = {
      addEventListener(type: string, listener: Listener, options: unknown) {
        listeners.set(type, { listener, options });
      },
      parent: {
        postMessage(message: unknown, target: string) {
          posted.push({ message, target });
        },
      },
    };
    const clock = { now: () => now };
    // 後端の予約。進めた時刻に来たものを時刻順に走らせる。
    let nextTimer = 1;
    const timers = new Map<number, { at: number; callback: () => void }>();
    const setTimer = (callback: () => void, ms: number) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, callback });
      return id;
    };
    const clearTimer = (id: number) => timers.delete(id);
    new Function("window", "Date", "setTimeout", "clearTimeout", body)(
      win,
      clock,
      setTimer,
      clearTimer
    );
    const fire = (type: string, event: Record<string, unknown>) =>
      listeners.get(type)!.listener({ isTrusted: true, ...event });
    return {
      listeners,
      posted,
      fire,
      advance(ms: number) {
        const until = now + ms;
        for (;;) {
          const due = [...timers.entries()]
            .filter(([, t]) => t.at <= until)
            .sort(([, a], [, b]) => a.at - b.at)[0];
          if (due === undefined) break;
          timers.delete(due[0]);
          now = due[1].at;
          due[1].callback();
        }
        now = until;
      },
    };
  }

  const ACTIVITY = {
    message: { source: "p5stage-sketch", kind: "activity" },
    target: "https://preview.example",
  };

  it("捕捉段で受け身に聞く (スケッチの動作を止めない)。キーは聞かない", () => {
    const { listeners } = runBridge();
    expect([...listeners.keys()].sort()).toEqual([
      "pointerdown",
      "pointermove",
      "pointerout",
      "pointerover",
    ]);
    for (const { options } of listeners.values()) {
      expect(options).toEqual({ capture: true, passive: true });
    }
  });

  it("ポインタが動いた・押したら知らせる", () => {
    const { posted, fire, advance } = runBridge();
    fire("pointermove", { screenX: 1, screenY: 1 });
    advance(500);
    fire("pointerdown", { screenX: 1, screenY: 1 });
    expect(posted).toEqual([ACTIVITY, ACTIVITY]);
  });

  it("間隔の内は 1 回にまとめ、最後の動きは間隔が明けてから送る", () => {
    const { posted, fire, advance } = runBridge();
    for (let i = 0; i < 10; i += 1) {
      fire("pointermove", { screenX: i, screenY: 0 });
      advance(40);
    }
    // 400ms の間に 10 回動いても、すぐ送ったのは最初の 1 回だけ。
    expect(posted).toHaveLength(1);
    // 間隔が明けた時点で、まとめた分を 1 回送る。
    advance(100);
    expect(posted).toHaveLength(2);
    // 何も来なければそれ以上は送らない。
    advance(2_000);
    expect(posted).toHaveLength(2);
    fire("pointermove", { screenX: 100, screenY: 0 });
    expect(posted).toHaveLength(3);
  });

  it("間隔の内の 1 回きりの動きも落とさない (#527)", () => {
    // 作品の上で動かした直後に札へ乗り、また作品の上へ移って止めた形。本体は作品の上に
    // ポインタがあることをこの知らせでしか知れないので、落とすと札が消えなくなる。
    const { posted, fire, advance } = runBridge();
    fire("pointermove", { screenX: 1, screenY: 1 });
    advance(200);
    fire("pointermove", { screenX: 50, screenY: 50 });
    expect(posted).toHaveLength(1);
    advance(300);
    expect(posted).toEqual([ACTIVITY, ACTIVITY]);
  });

  it("画面上の位置が変わらない動き (合成されたもの) では知らせない", () => {
    const { posted, fire, advance } = runBridge();
    fire("pointermove", { screenX: 5, screenY: 5 });
    advance(1000);
    fire("pointermove", { screenX: 5, screenY: 5 });
    expect(posted).toHaveLength(1);
  });

  it("作品の外へ出て同じ位置へ戻ってきた動きは数える (#527)", () => {
    const { posted, fire, advance } = runBridge();
    fire("pointermove", { screenX: 5, screenY: 5 });
    advance(1000);
    // 文書の外へ出た (行き先が無い)。
    fire("pointerout", { relatedTarget: null });
    advance(1000);
    fire("pointermove", { screenX: 5, screenY: 5 });
    expect(posted).toHaveLength(2);
  });

  it("外から入ってきた (pointerover の行き元が無い) ときも位置を忘れる (#527)", () => {
    // preview が別のプロセスにあると、Chrome は出たときの pointerout を作品へ送らないことがある。
    const { posted, fire, advance } = runBridge();
    fire("pointermove", { screenX: 5, screenY: 5 });
    advance(1000);
    fire("pointerover", { relatedTarget: null });
    fire("pointermove", { screenX: 5, screenY: 5 });
    expect(posted).toHaveLength(2);
  });

  it("作品の中の要素どうしの出入りでは位置を忘れない", () => {
    const { posted, fire, advance } = runBridge();
    fire("pointermove", { screenX: 5, screenY: 5 });
    advance(1000);
    fire("pointerout", { relatedTarget: {} });
    fire("pointerover", { relatedTarget: {} });
    fire("pointermove", { screenX: 5, screenY: 5 });
    expect(posted).toHaveLength(1);
  });

  it("見る人の手ではない (組み立てた) イベントでは知らせない", () => {
    // エディタがマウスの位置を渡すために作るイベント (ADR 0028) で札を出さない。
    const { posted, fire } = runBridge();
    fire("pointermove", { isTrusted: false, screenX: 1, screenY: 1 });
    fire("pointerdown", { isTrusted: false });
    expect(posted).toEqual([]);
  });
});

describe("permissionBridgeScript (実行) — #627", () => {
  function error(name: string): Error {
    const value = new Error(name);
    value.name = name;
    return value;
  }

  /**
   * 橋渡しを走らせる。`policy` は文書の Permissions Policy で許されている機能
   * (null なら Policy を読めないブラウザ)。`outcome` は元の関数の結果。
   */
  function runBridge(options: {
    policy: string[] | null;
    outcome: () => Promise<unknown>;
  }) {
    const body = scriptBody(permissionBridgeScript("https://preview.example"));
    const posted: { message: unknown; target: string }[] = [];
    const calls: { self: unknown; args: unknown[] }[] = [];
    const original = function (this: unknown, ...args: unknown[]) {
      calls.push({ self: this, args });
      return options.outcome();
    };
    const mediaDevices = { getUserMedia: original };
    const nav = { mediaDevices, requestMIDIAccess: original };
    const allowed = options.policy;
    const doc = {
      permissionsPolicy:
        allowed === null
          ? undefined
          : { allowsFeature: (feature: string) => allowed.includes(feature) },
    };
    const win = {
      parent: {
        postMessage(message: unknown, target: string) {
          posted.push({ message, target });
        },
      },
    };
    new Function("window", "document", "navigator", body)(win, doc, nav);
    return { posted, calls, mediaDevices, nav };
  }

  /** 失敗の後始末 (then の第 2 引数) が走るのを待つ。 */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("委譲されていないカメラ・マイクで断られたら、その機能を知らせる", async () => {
    const bridge = runBridge({
      policy: ["autoplay"],
      outcome: () => Promise.reject(error("NotAllowedError")),
    });
    await expect(
      bridge.mediaDevices.getUserMedia({ video: true, audio: true })
    ).rejects.toThrow("NotAllowedError");
    await settle();
    expect(bridge.posted).toEqual([
      {
        message: {
          source: "p5stage-sketch",
          kind: "permission-blocked",
          features: ["camera", "microphone"],
        },
        target: "https://preview.example",
      },
    ]);
  });

  it("元の関数を同じ this と引数で呼び、結果を変えない", async () => {
    const stream = { id: "s" };
    const bridge = runBridge({
      policy: ["camera"],
      outcome: () => Promise.resolve(stream),
    });
    const constraints = { video: true };
    await expect(bridge.mediaDevices.getUserMedia(constraints)).resolves.toBe(
      stream
    );
    expect(bridge.calls).toEqual([
      { self: bridge.mediaDevices, args: [constraints] },
    ]);
    await settle();
    expect(bridge.posted).toEqual([]);
  });

  it("委譲されたうえで閲覧者が断ったときは知らせない", async () => {
    const bridge = runBridge({
      policy: ["camera", "microphone"],
      outcome: () => Promise.reject(error("NotAllowedError")),
    });
    await bridge.mediaDevices.getUserMedia({ video: true }).catch(() => {});
    await settle();
    expect(bridge.posted).toEqual([]);
  });

  it("許可と関係の無い失敗 (デバイスが無いなど) は知らせない", async () => {
    const bridge = runBridge({
      policy: [],
      outcome: () => Promise.reject(error("NotFoundError")),
    });
    await bridge.mediaDevices.getUserMedia({ video: true }).catch(() => {});
    await settle();
    expect(bridge.posted).toEqual([]);
  });

  it("MIDI も知らせる (SecurityError で断るブラウザがある)", async () => {
    const bridge = runBridge({
      policy: [],
      outcome: () => Promise.reject(error("SecurityError")),
    });
    await bridge.nav.requestMIDIAccess().catch(() => {});
    await settle();
    expect(bridge.posted.map((p) => p.message)).toEqual([
      {
        source: "p5stage-sketch",
        kind: "permission-blocked",
        features: ["midi"],
      },
    ]);
  });

  it("Policy を読めないブラウザでは、求めた機能をそのまま知らせる", async () => {
    const bridge = runBridge({
      policy: null,
      outcome: () => Promise.reject(error("NotAllowedError")),
    });
    await bridge.mediaDevices.getUserMedia({ audio: true }).catch(() => {});
    await settle();
    expect(bridge.posted.map((p) => p.message)).toEqual([
      {
        source: "p5stage-sketch",
        kind: "permission-blocked",
        features: ["microphone"],
      },
    ]);
  });
});

describe("mediaUseBridgeScript (実行) — #1042", () => {
  /**
   * 橋渡しを走らせる。`legacy` は古い名前 (`webkitGetUserMedia`) だけを持つブラウザ。
   * 元の関数は呼ばれた順を `log` に残し、`outcome` を返す。
   */
  function runBridge(
    options: { legacy?: boolean; outcome?: () => unknown } = {}
  ) {
    const body = scriptBody(mediaUseBridgeScript("https://preview.example"));
    const log: string[] = [];
    const posted: { message: unknown; target: string }[] = [];
    const calls: { self: unknown; args: unknown[] }[] = [];
    const original = function (this: unknown, ...args: unknown[]) {
      log.push("call");
      calls.push({ self: this, args });
      return options.outcome?.();
    };
    const mediaDevices = options.legacy
      ? undefined
      : { getUserMedia: original };
    const nav: Record<string, unknown> = { mediaDevices };
    if (options.legacy) nav.webkitGetUserMedia = original;
    const win = {
      parent: {
        postMessage(message: unknown, target: string) {
          log.push("post");
          posted.push({ message, target });
        },
      },
    };
    new Function("window", "navigator", body)(win, nav);
    return { posted, calls, log, mediaDevices, nav };
  }

  const used = (features: string[]) => ({
    message: { source: "p5stage-sketch", kind: "media-used", features },
    target: "https://preview.example",
  });

  it("呼んだ時点で、求めた入力を元の関数より先に知らせる", () => {
    const bridge = runBridge();
    void bridge.mediaDevices?.getUserMedia({ video: true, audio: true });
    expect(bridge.posted).toEqual([used(["camera", "microphone"])]);
    expect(bridge.log).toEqual(["post", "call"]);
  });

  it("映像だけ・音だけを分けて知らせ、どちらも求めなければ知らせない", () => {
    const bridge = runBridge();
    void bridge.mediaDevices?.getUserMedia({ video: { width: 320 } });
    void bridge.mediaDevices?.getUserMedia({ audio: true });
    void bridge.mediaDevices?.getUserMedia({});
    void bridge.mediaDevices?.getUserMedia();
    expect(bridge.posted).toEqual([used(["camera"]), used(["microphone"])]);
  });

  it("元の関数を同じ this と引数で呼び、結果を変えない (断られても知らせは取り消さない)", async () => {
    const stream = { id: "s" };
    const bridge = runBridge({ outcome: () => Promise.resolve(stream) });
    const constraints = { video: true };
    await expect(bridge.mediaDevices?.getUserMedia(constraints)).resolves.toBe(
      stream
    );
    expect(bridge.calls).toEqual([
      { self: bridge.mediaDevices, args: [constraints] },
    ]);

    const denied = runBridge({
      outcome: () => Promise.reject(new Error("NotAllowedError")),
    });
    await expect(
      denied.mediaDevices?.getUserMedia({ video: true })
    ).rejects.toThrow("NotAllowedError");
    expect(denied.posted).toEqual([used(["camera"])]);
  });

  it("古い名前 (コールバックで答える) も知らせる", () => {
    const bridge = runBridge({ legacy: true });
    const call = bridge.nav.webkitGetUserMedia as (
      constraints: unknown,
      ok: () => void,
      ng: () => void
    ) => void;
    call.call(
      bridge.nav,
      { video: true },
      () => {},
      () => {}
    );
    expect(bridge.posted).toEqual([used(["camera"])]);
    expect(bridge.calls).toHaveLength(1);
  });
});

describe("projectionBridgeScript (実行) — #1334", () => {
  function runBridge() {
    const calls: unknown[][] = [];
    const settings: string[] = [];
    const listeners: (() => void)[] = [];
    const listen = (_type: string, run: () => void) => listeners.push(run);
    class Canvas {
      getContext(...args: unknown[]) {
        calls.push(args);
        return this;
      }
    }
    const win = {
      devicePixelRatio: 2,
      p5: undefined as unknown,
      addEventListener: listen,
      parent: {
        postMessage: ({ setting }: { setting: string }, target: string) => {
          expect(target).toBe("https://c-key.example");
          settings.push(setting);
        },
      },
    };
    new Function(
      "window",
      "document",
      "HTMLCanvasElement",
      scriptBody(projectionBridgeScript("https://c-key.example"))
    )(win, { addEventListener: listen }, Canvas);
    return {
      win,
      canvas: new Canvas(),
      calls,
      settings,
      loaded: () => listeners.forEach((run) => run()),
    };
  }

  it("WebGL の preserveDrawingBuffer を true にし、false の指定を 1 度だけ知らせる", () => {
    const { canvas, calls, settings } = runBridge();
    expect(canvas.getContext("webgl2", { alpha: false })).toBe(canvas);
    expect(settings).toEqual([]);
    canvas.getContext("webgl", { preserveDrawingBuffer: false });
    canvas.getContext("webgl2", { preserveDrawingBuffer: false });
    expect(calls).toEqual([
      ["webgl2", { alpha: false, preserveDrawingBuffer: true }],
      ["webgl", { preserveDrawingBuffer: true }],
      ["webgl2", { preserveDrawingBuffer: true }],
    ]);
    expect(settings).toEqual(["preserveDrawingBuffer"]);
  });

  it("2D の canvas には触らない", () => {
    const { canvas, calls } = runBridge();
    const options = { willReadFrequently: true };
    canvas.getContext("2d", options);
    expect(calls).toEqual([["2d", options]]);
    expect(calls[0]![1]).toBe(options);
  });

  it("画素密度を 1 に見せ、作品の pixelDensity(値) は 1 で呼ぶ", () => {
    const { win, settings, loaded } = runBridge();
    expect(win.devicePixelRatio).toBe(1);

    const densities: unknown[] = [];
    class P5 {
      pixelDensity(...args: unknown[]) {
        densities.push(...args);
        return args.length === 0 ? "読む" : this;
      }
    }
    win.p5 = P5;
    loaded();
    loaded();
    const sketch = new P5();
    expect(sketch.pixelDensity()).toBe("読む");
    expect(sketch.pixelDensity(1)).toBe(sketch);
    expect(settings).toEqual([]);
    sketch.pixelDensity(2);
    expect(settings).toEqual(["pixelDensity"]);
    // `createGraphics` の canvas は p5 のインスタンスではない。そのまま通す。
    P5.prototype.pixelDensity.call({} as P5, 3);
    expect(densities).toEqual([1, 1, 3]);
  });
});

describe("networkBridgeScript (実行) — #835", () => {
  function runBridge() {
    const hosts: string[] = [];
    let observe: (
      entries: { initiatorType: string; name: string }[]
    ) => void = () => undefined;
    class Observer {
      constructor(callback: (list: object) => void) {
        observe = (entries) => callback({ getEntries: () => entries });
      }
      observe() {}
    }
    class Socket {
      constructor(readonly url: string) {}
    }
    const win = {
      WebSocket: Socket,
      parent: {
        postMessage: ({ host }: { host: string }, target: string) => {
          expect(target).toBe("https://c-key.example");
          hosts.push(host);
        },
      },
    };
    new Function(
      "window",
      "document",
      "PerformanceObserver",
      scriptBody(networkBridgeScript("https://c-key.example"))
    )(win, { baseURI: "https://c-key.example/runner/" }, Observer);
    return {
      win,
      hosts,
      observe: (...args: Parameters<typeof observe>) => observe(...args),
    };
  }

  it("外部のホストをホストごとに 1 回だけ知らせる", () => {
    const { hosts, observe } = runBridge();
    observe([
      { initiatorType: "fetch", name: "https://api.example/a" },
      { initiatorType: "img", name: "https://api.example/b.png" },
      { initiatorType: "img", name: "https://c-key.example/runner/files/x" },
    ]);
    expect(hosts).toEqual(["api.example"]);
  });

  it("始めに読めば足りるスクリプトと CSS は知らせない", () => {
    const { hosts, observe } = runBridge();
    observe(
      ["script", "link", "css"].map((initiatorType) => ({
        initiatorType,
        name: "https://cdn.example/p5.js",
      }))
    );
    expect(hosts).toEqual([]);
  });

  it("WebSocket は接続先を知らせ、そのまま使える", () => {
    const { win, hosts } = runBridge();
    const socket = new win.WebSocket("wss://live.example/room");
    expect(socket).toBeInstanceOf(win.WebSocket);
    expect(socket.url).toBe("wss://live.example/room");
    expect(hosts).toEqual(["live.example"]);
  });
});
