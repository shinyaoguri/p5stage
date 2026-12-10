import { describe, expect, it } from "vitest";

import { SHORTCUT_CASES } from "../../../packages/shared/test/shortcut-cases";
import {
  activityBridgeScript,
  consoleBridgeScript,
  fileLoaderBridgeScript,
  serializeForScript,
  shortcutBridgeScript,
} from "../client/src/bridge-scripts";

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
    const body = fileLoaderBridgeScript(urls)
      .replace(/^<script>/, "")
      .replace(/<\/script>$/, "");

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

  function runBridge() {
    const body = shortcutBridgeScript("https://preview.example")
      .replace(/^<script>/, "")
      .replace(/<\/script>$/, "");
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
    const body = activityBridgeScript("https://preview.example", intervalMs)
      .replace(/^<script>/, "")
      .replace(/<\/script>$/, "");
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
    new Function("window", "Date", body)(win, clock);
    const fire = (type: string, event: Record<string, unknown>) =>
      listeners.get(type)!.listener({ isTrusted: true, ...event });
    return {
      listeners,
      posted,
      fire,
      advance(ms: number) {
        now += ms;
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

  it("間隔の内は 1 回にまとめる", () => {
    const { posted, fire, advance } = runBridge();
    for (let i = 0; i < 10; i += 1) {
      fire("pointermove", { screenX: i, screenY: 0 });
      advance(40);
    }
    expect(posted).toHaveLength(1);
    advance(500);
    fire("pointermove", { screenX: 100, screenY: 0 });
    expect(posted).toHaveLength(2);
  });

  it("画面上の位置が変わらない動き (合成されたもの) では知らせない", () => {
    const { posted, fire, advance } = runBridge();
    fire("pointermove", { screenX: 5, screenY: 5 });
    advance(1000);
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
