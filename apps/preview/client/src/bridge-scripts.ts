/**
 * スケッチ文書へ差し込むブリッジスクリプト。
 *
 * ここで作る文字列は**スケッチ文書の中で**動く。ランナーとスケッチはどちらも
 * preview オリジンなので (ADR 0007)、両者の postMessage は同一オリジン間の通信になる。
 * 本体まで届けるのはランナーの役目で、ブリッジは親 (= ランナー) までしか知らない。
 *
 * 中身はテンプレートリテラルで組み立てるので、スクリプトに書くバックスラッシュは `\\` と
 * 重ねる。`\b` はバックスペースになり、正規表現の語の境界にならない (#935)。
 */

import type { LocalizedLanguage } from "@p5stage/shared";

/** 作者のコンソールに出す文。スクリプトに埋めるので、JS の文字列リテラルにしておく。 */
const CONSOLE_TEXT = {
  en: {
    script: JSON.stringify("Couldn't load the script: "),
    scriptImport: JSON.stringify(" (it, or a file it imports, wasn't found)"),
    module: JSON.stringify(
      "Couldn't load the module (a file it imports wasn't found)"
    ),
    stylesheet: JSON.stringify("Couldn't load the stylesheet: "),
    gltf: JSON.stringify("p5's loadModel can't read glTF (.gltf / .glb): "),
    gltfRemedy: JSON.stringify(
      " — export it as OBJ (.obj) or STL (.stl), or load it with a library such as three.js"
    ),
  },
  ja: {
    script: JSON.stringify("スクリプトを読み込めませんでした: "),
    scriptImport: JSON.stringify(
      " (このファイルか、ここから import しているファイルが見つかりません)"
    ),
    module: JSON.stringify(
      "module を読み込めませんでした (import しているファイルが見つかりません)"
    ),
    stylesheet: JSON.stringify("スタイルシートを読み込めませんでした: "),
    gltf: JSON.stringify(
      "p5 の loadModel は glTF (.gltf / .glb) を読めません: "
    ),
    gltfRemedy: JSON.stringify(
      " — OBJ (.obj) か STL (.stl) に書き出し直してください (glTF は three.js など、p5 の外のライブラリで使えます)"
    ),
  },
} as const satisfies Record<LocalizedLanguage, Record<string, string>>;

/**
 * `<script>` の中へ埋め込むときに潰す文字。
 * `<` は `</script>` で文書が閉じてしまうのを防ぐため。U+2028 / U+2029 は
 * JS の行終端として解釈されるため。
 */
const SCRIPT_ESCAPES: readonly (readonly [string, string])[] = [
  ["<", "\\u003c"],
  [String.fromCharCode(0x2028), "\\u2028"],
  [String.fromCharCode(0x2029), "\\u2029"],
];

/** 値を `<script>` の中へ安全に埋め込める JSON 文字列にする。 */
export function serializeForScript(value: unknown): string {
  let json = JSON.stringify(value);
  for (const [from, to] of SCRIPT_ESCAPES) {
    json = json.split(from).join(to);
  }
  return json;
}

/**
 * console 出力と未捕捉エラーを親 (ランナー) へ転送する。
 * 元の console も呼ぶので、devtools では通常どおり見える。
 *
 * スケッチの代わりにコンソールへ出す知らせ ({@link modelFormatNoticeScript}) も
 * ここに続ける。
 */
export function consoleBridgeScript(
  runnerOrigin: string,
  language: LocalizedLanguage = "ja"
): string {
  const text = CONSOLE_TEXT[language];
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};
  var LEVELS = ["log", "info", "warn", "error", "debug"];

  function stringify(value) {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (value instanceof Error) return value.stack || String(value);
    if (typeof value === "object") {
      try {
        return JSON.stringify(value, null, 2);
      } catch (e) {
        return String(value);
      }
    }
    return String(value);
  }

  function send(level, args, error) {
    try {
      var data = {
        source: "p5stage-sketch",
        level: level,
        message: Array.prototype.map.call(args, stringify).join(" "),
        timestamp: Date.now(),
      };
      if (error) data.error = error;
      window.parent.postMessage(data, TARGET);
    } catch (e) {
      /* 転送に失敗してもスケッチの実行は続ける */
    }
  }

  // エラーの要点と、場所を探す素材 (#1294)。ファイル名に直すのはランナー (error-origin.ts)。
  function describe(reason, summary, event) {
    var isError = reason instanceof Error;
    return {
      summary: isError ? String(reason) : summary,
      stack: isError && reason.stack ? String(reason.stack) : "",
      url: (event && event.filename) || "",
      line: (event && event.lineno) || 0,
      column: (event && event.colno) || 0,
    };
  }

  LEVELS.forEach(function (level) {
    var original = console[level] ? console[level].bind(console) : null;
    console[level] = function () {
      if (original) original.apply(null, arguments);
      // 作品が捕まえて出したエラーも、捕まえ損ねたエラーと同じ形で読めるようにする。
      var caught =
        level === "error" && arguments.length === 1 && arguments[0] instanceof Error;
      send(level, arguments, caught ? describe(arguments[0], "") : null);
    };
  });

  window.addEventListener("error", function (event) {
    var where = event.lineno ? " (line " + event.lineno + ")" : "";
    var message = String(event.message);
    var error = describe(event.error, message.replace(/^Uncaught /, ""), event);
    // 呼び出しの並びがあれば、それも全文に残す (Safari のスタックには文が入らない)。
    var full = message + where;
    if (error.stack.indexOf("\\n") >= 0) {
      full =
        (error.stack.indexOf(error.summary) < 0 ? error.summary + "\\n" : "") +
        error.stack;
    }
    send("error", [full], error);
  });

  window.addEventListener("unhandledrejection", function (event) {
    var reason = stringify(event.reason);
    send(
      "error",
      ["Unhandled promise rejection: " + reason],
      describe(event.reason, reason)
    );
  });

  // 要素の読み込み失敗。この error は泡立たないので、上の聞き方には届かない (#619)。
  // module は依存の取得に失敗したときも、その script 要素の error になる。
  window.addEventListener(
    "error",
    function (event) {
      var target = event.target;
      if (!target || target === window || !target.tagName) return;
      var tag = target.tagName.toLowerCase();
      if (tag === "script") {
        var isModule = target.type === "module";
        var src = target.getAttribute("src");
        if (src) {
          send("error", [
            ${text.script} + src +
              (isModule
                ? ${text.scriptImport}
                : ""),
          ]);
        } else if (isModule) {
          send("error", [
            ${text.module},
          ]);
        }
        return;
      }
      if (tag === "link" && /\\bstylesheet\\b/i.test(target.rel || "")) {
        send("error", [
          ${text.stylesheet} + target.getAttribute("href"),
        ]);
      }
    },
    true
  );
})();
</script>
${modelFormatNoticeScript(language)}`;
}

/**
 * p5 の `loadModel` に glTF / GLB が渡されたら、コンソールへ警告を出す (#623)。
 *
 * p5 の `loadModel` が読むのは OBJ と STL だけで、ほかの拡張子は**黙って OBJ として
 * 解析する** (2.4.0 で確認)。glTF は空の形になり、何も描かれない理由がどこにも出ない。
 * エラーにはせず、p5 の動きも変えない。
 *
 * 包むのは `p5.prototype.loadModel` の 1 か所。global mode は p5 がインスタンスを作る
 * ときにこれを `window` へ束ね、instance mode は呼ぶたびにここを引くので、両方に効く。
 * 作品が書いた `loadModel` (グローバルの関数・インスタンスへの代入・アドオンによる
 * prototype の上書き) は触らない — glTF を読める実装かもしれない。
 *
 * p5 が現れるのを次の 3 つで待つ。`window.p5` に setter を置けば 1 つで済むが、p5 を
 * 使わない作品から見える `window` が変わる (`"p5" in window` が真になる)。
 *
 * - script 要素の `load`: 読み込んだ直後。後に続くスクリプトより先に包める
 * - window の `load`: p5 が HTML に直に書かれているとき。ここは p5 より先に聞いている
 *   ので、p5 の起動より先に走る (それまでに作品が prototype を上書きしていれば、
 *   その `loadModel` を包む。呼び出しはそのまま通る)
 * - `p5Ready`: 実行中に後から足された p5 2.x。script の `load` より先に起動する
 *
 * ES module の p5 (`import p5 from …`) は `window.p5` を置かないので、知らせは出ない。
 */
export function modelFormatNoticeScript(
  language: LocalizedLanguage = "ja"
): string {
  const text = CONSOLE_TEXT[language];
  return `<script>
(function () {
  var wrapped = null;

  function isGltf(path) {
    if (typeof path !== "string") return false;
    return /\\.(gltf|glb)$/i.test(path.split(/[?#]/)[0]);
  }

  function wrap() {
    var prototype = typeof window.p5 === "function" ? window.p5.prototype : null;
    if (!prototype || prototype === wrapped) return;
    var original = prototype.loadModel;
    if (typeof original !== "function") return;
    wrapped = prototype;
    prototype.loadModel = function (path) {
      if (isGltf(path)) {
        console.warn(
          ${text.gltf} + path + ${text.gltfRemedy}
        );
      }
      return original.apply(this, arguments);
    };
  }

  document.addEventListener("load", wrap, true);
  window.addEventListener("load", wrap);
  window.addEventListener("p5Ready", wrap);
})();
</script>`;
}

/**
 * ファイル名で書かれた参照を実行時 URL へ振り替える。
 *
 * 振り替え先は 2 種類ある — スケッチ内のテキストファイル (Service Worker の URL か
 * blob URL — ADR 0096) と、
 * アセット (配信オリジンの URL — ADR 0014)。どちらも「絶対 URL → 実行時 URL」の
 * 1 つの表にまとめてあるので、ここでは区別しない。
 *
 * **fetch と XHR だけでは足りない。** p5 1.x の `loadImage` は、GIF を見分けるために
 * 一度 `fetch(path)` した後、GIF でなければ `img.src = path` に**元のパスをそのまま**
 * 渡す。画像が読めるかどうかはこちらの経路で決まるので、`src` の代入と
 * `setAttribute` も同じ表で解決する。
 *
 * **p5 の翻訳ファイル (`./<navigator.language>.json`) には空の翻訳 `{}` で答える
 * (#229)。** p5 2.x の FES は起動時に localStorage → 文書相対の `./<言語>.json` →
 * CDN の `translations/<言語>/extracted.json` の順に翻訳を探し、取れたものを
 * localStorage にしまう。スケッチは srcdoc なので 2 本目はランナー文書の URL 基準になり、
 * ランナーにも CDN にも無いので毎回 404 が 2 本出ていた。空の翻訳は何も足さず、
 * FES は組み込みの英語で出るので表示は変わらない。p5 がそれをしまうので、
 * 同じ言語・同じ版では次の実行から fetch 自体が起きない。
 * スケッチに同じ名前のファイルがあれば、上の表が先に当たってそちらが読まれる。
 * 2.4.0 の時点で CDN にある翻訳 (`en` / `zh-CN`) は中身が英語で、塞いで失うものは無い。
 * p5 が実際の翻訳を配るようになったら、ここで答えるのをやめるか CDN へ回すかを見直す。
 *
 * @param runtimeUrls 絶対 URL → 実行時 URL (buildRuntimeUrlMap の出力)
 */
export function fileLoaderBridgeScript(
  runtimeUrls: Record<string, string>
): string {
  return `<script>
(function () {
  var URLS = ${serializeForScript(runtimeUrls)};

  function resolve(input) {
    if (typeof input !== "string") return null;
    try {
      return URLS[new URL(input, document.baseURI).href] || null;
    } catch (e) {
      return null;
    }
  }

  var TRANSLATION_URL = null;
  try {
    TRANSLATION_URL = new URL(navigator.language + ".json", document.baseURI).href;
  } catch (e) {}

  function isTranslationRequest(input) {
    if (TRANSLATION_URL === null || typeof input !== "string") return false;
    try {
      return new URL(input, document.baseURI).href === TRANSLATION_URL;
    } catch (e) {
      return false;
    }
  }

  var nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      var target = typeof input === "string" ? input : input && input.url;
      var mapped = resolve(target);
      if (mapped) return nativeFetch.call(window, mapped, init);
      if (typeof Response === "function" && isTranslationRequest(target)) {
        return Promise.resolve(
          new Response("{}", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      }
      return nativeFetch.apply(window, arguments);
    };
  }

  var nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    var mapped = resolve(url);
    if (mapped) args[1] = mapped;
    return nativeOpen.apply(this, args);
  };

  // 要素の src。代入された値を解決してから元の setter へ渡す。
  // 読み返すと解決後の URL が返るが、元の名前を保つために表を持ち回るより、
  // 差し替えを 1 段で終わらせる方が壊れにくい。
  function patchUrlProperty(prototype, property) {
    if (!prototype) return;
    var descriptor = Object.getOwnPropertyDescriptor(prototype, property);
    if (!descriptor || !descriptor.set || !descriptor.get) return;
    Object.defineProperty(prototype, property, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get: function () {
        return descriptor.get.call(this);
      },
      set: function (value) {
        descriptor.set.call(this, resolve(value) || value);
      },
    });
  }

  patchUrlProperty(window.HTMLImageElement && HTMLImageElement.prototype, "src");
  patchUrlProperty(window.HTMLMediaElement && HTMLMediaElement.prototype, "src");
  patchUrlProperty(window.HTMLSourceElement && HTMLSourceElement.prototype, "src");

  // 属性で書く経路 (createImg 相当・独自ローダ)。src / href だけを見る。
  var nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (typeof name === "string") {
      var lowered = name.toLowerCase();
      if (lowered === "src" || lowered === "href") {
        var mapped = resolve(value);
        if (mapped) return nativeSetAttribute.call(this, name, mapped);
      }
    }
    return nativeSetAttribute.apply(this, arguments);
  };
})();
</script>`;
}

/**
 * キーボードショートカットを親 (ランナー) へ中継する (操作モード — #178 / ADR 0031)。
 *
 * 操作モードの間はフォーカスがスケッチの文書にあり、本体にもランナーにも keydown は
 * 届かない。中継するのは **⌘/Ctrl + `\` (戻る)・⌘/Ctrl + Shift + `\` (分割表示の切り替え —
 * ADR 0032)・⌘/Ctrl + Enter (実行) の 3 つだけ**で、それ以外のキーはすべてそのまま
 * スケッチへ届く。分割表示ではプレビューを何も覆わないので、スケッチをクリックした後は
 * フォーカスがここにあることが多い。
 *
 * スケッチのコードより先に走るよう `<head>` の先頭に差し込み、`window` の捕捉段で
 * 聞く。中継するキーは既定の動作を止め、スケッチの他のリスナにも渡さない (本体の操作で
 * あって、スケッチへの入力ではない)。
 *
 * 判定の規則は `@p5stage/shared` の `shortcutAction` と同じものを ES5 で書き写して
 * ある (この中身は文字列で、モジュールを読み込めない)。両者は同じ表でテストする
 * (`packages/shared/test/shortcut-cases.ts`)。
 */
export function shortcutBridgeScript(
  runnerOrigin: string,
  relaySave: boolean
): string {
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};
  var RELAY_SAVE = ${serializeForScript(relaySave)};

  function actionFor(event) {
    if (event.isComposing || event.keyCode === 229) return null;
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
    if (event.key === "Enter") return "run";
    var backslash =
      event.key === "\\\\" || event.key === "\\u00a5" || event.code === "IntlYen";
    if (event.shiftKey) {
      return backslash || event.key === "|" ? "toggle-split" : null;
    }
    if (event.key === "s" || event.key === "S") {
      return RELAY_SAVE ? "save" : null;
    }
    return backslash ? "toggle-interact" : null;
  }

  window.addEventListener(
    "keydown",
    function (event) {
      var action = actionFor(event);
      if (action === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (action === "save" && event.repeat) return;
      try {
        window.parent.postMessage(
          { source: "p5stage-sketch", kind: "shortcut", action: action },
          TARGET
        );
      } catch (e) {
        /* 中継に失敗しても、戻るボタンが残っている */
      }
    },
    true
  );
})();
</script>`;
}

/**
 * 作品の上で見る人が手を動かしたことを親 (ランナー) へ知らせる (#505)。
 *
 * 作品ページは版と反応の札を、手を動かした時だけ出す。作品は別オリジンの iframe の
 * さらに内側で動くので、その上の動きは本体の文書に届かない。ここで拾ってランナーへ
 * 渡し、ランナーが本体へ `activity` として中継する。
 *
 * - 拾うのは**見る人の手**だけ: `isTrusted` で、エディタがマウスの位置を渡すために
 *   組み立てたイベント (ADR 0028 の `PointerRelay`) や、スケッチが自分で投げたものを除く。
 *   ポインタは画面上で実際に動いたときだけ数える (スクロールなどで座標の変わらない
 *   `pointermove` が合成されることがある — エディタの帯の `pointerMoved` と同じ事情)。
 *   作品の外との出入りで位置を忘れ、同じ位置へ戻ってきた動きも数える
 * - キー入力は拾わない。キーで遊ぶ作品で、遊んでいる間ずっと札が出たままになる
 * - 送る頻度は `intervalMs` に 1 回まで絞る (動きのたびに送らない)。間隔の内に来た最後の
 *   動きは落とさず、間隔が明けたら送る (`trailing-throttle.ts` と同じ形 — #527。本体は作品の
 *   上にポインタがあることをこの知らせでしか知れない)
 * - 既定の動作も伝播も止めない (札を出すタップは、作品にもそのまま届く)
 */
export function activityBridgeScript(
  runnerOrigin: string,
  intervalMs: number
): string {
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};
  var INTERVAL = ${serializeForScript(intervalMs)};
  var last = -Infinity;
  var pending = null;
  var lastX = null;
  var lastY = null;

  function post() {
    pending = null;
    last = Date.now();
    try {
      window.parent.postMessage(
        { source: "p5stage-sketch", kind: "activity" },
        TARGET
      );
    } catch (e) {
      /* 知らせが届かなくても、札は帯の上の動きで出せる */
    }
  }

  function send() {
    var wait = INTERVAL - (Date.now() - last);
    if (wait <= 0) {
      if (pending !== null) clearTimeout(pending);
      post();
      return;
    }
    if (pending === null) pending = setTimeout(post, wait);
  }

  window.addEventListener(
    "pointermove",
    function (event) {
      if (!event.isTrusted) return;
      var moved = event.screenX !== lastX || event.screenY !== lastY;
      lastX = event.screenX;
      lastY = event.screenY;
      if (moved) send();
    },
    { capture: true, passive: true }
  );
  window.addEventListener(
    "pointerdown",
    function (event) {
      if (event.isTrusted) send();
    },
    { capture: true, passive: true }
  );
  // 作品の外との出入りで位置を忘れる。戻ってきたのが出たときと同じ位置でも、戻った動きを
  // 数える (位置の比べは、作品の中で止まったポインタに合成される動きを除くためのもの)。
  // 外との出入りは relatedTarget が無い。preview が本体と別のプロセスにあると、Chrome は
  // 出たときの pointerout を作品へ送らないことがあるので、入ったときの pointerover でも忘れる。
  function forget(event) {
    if (!event.isTrusted || event.relatedTarget !== null) return;
    lastX = null;
    lastY = null;
  }
  window.addEventListener("pointerout", forget, { capture: true, passive: true });
  window.addEventListener("pointerover", forget, { capture: true, passive: true });
})();
</script>`;
}

/**
 * 委譲されていない機能を作品が使おうとして断られたことを親 (ランナー) へ知らせる (#627)。
 *
 * 閲覧の場面ではカメラ・マイク・MIDI を最初は委譲しない。作品の `getUserMedia` /
 * `requestMIDIAccess` を包み、断られたときに**文書の Permissions Policy で止められていた
 * 機能だけ**を知らせる。委譲されたうえで閲覧者がブラウザのプロンプトで断ったときは
 * 知らせない (もう一度尋ねても同じ答えになる)。Policy を読めないブラウザでは、求めた
 * 機能をそのまま知らせる — 本体は委譲済みなら無視する。
 *
 * - 作品から見た結果は変えない (同じ値で解決・同じエラーで失敗する)
 * - 知らせが届かなくても作品は動く (使えないのは断られた機能だけ)
 */
export function permissionBridgeScript(runnerOrigin: string): string {
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};
  var policy = document.permissionsPolicy || document.featurePolicy || null;

  function blocked(features) {
    if (policy === null || typeof policy.allowsFeature !== "function") {
      return features;
    }
    return features.filter(function (feature) {
      try {
        return !policy.allowsFeature(feature);
      } catch (e) {
        return true;
      }
    });
  }

  function report(features, error) {
    var name = error && error.name;
    if (name !== "NotAllowedError" && name !== "SecurityError") return;
    var list = blocked(features);
    if (list.length === 0) return;
    try {
      window.parent.postMessage(
        { source: "p5stage-sketch", kind: "permission-blocked", features: list },
        TARGET
      );
    } catch (e) {
      /* 知らせが届かなくても、作品は断られた機能なしで動く */
    }
  }

  function wrap(owner, name, featuresFor) {
    if (!owner || typeof owner[name] !== "function") return;
    var original = owner[name];
    owner[name] = function () {
      var features = featuresFor(arguments[0]);
      var result = original.apply(this, arguments);
      if (result && typeof result.then === "function") {
        result.then(null, function (error) {
          report(features, error);
        });
      }
      return result;
    };
  }

  var media = navigator.mediaDevices;
  wrap(media, "getUserMedia", function (constraints) {
    var features = [];
    if (constraints && constraints.video) features.push("camera");
    if (constraints && constraints.audio) features.push("microphone");
    return features;
  });
  wrap(navigator, "requestMIDIAccess", function () {
    return ["midi"];
  });
})();
</script>`;
}

/**
 * 作品がカメラ・マイクを使おうとしたことを親 (ランナー) へ知らせる (#447 の段 2 / #1042)。
 *
 * タイムラプスの静止画は、カメラかマイクを使った実行の分を既定では残さない (ADR 0156 決定 6)。
 * 撮影の答えに「その文書が使った入力」を載せるため、`getUserMedia` (と古い名前) を**呼んだ
 * 時点で**求めた入力を知らせる。許されるか・ストリームが届くかは待たない — 映像が画面に描かれる
 * より必ず前に届き、断られた・失敗した呼び出しも「使った」に数える (残さない側に倒す)。
 *
 * - 作品から見た結果は変えない (同じ this と引数で呼び、戻り値をそのまま返す)
 * - 作品が自分で包みを外す・入れ子の文書から呼ぶと知らせは来ない。エディタで動くのは作者自身の
 *   コードで、知らせを止めて困るのは作者のタイムラプスだけ
 */
export function mediaUseBridgeScript(runnerOrigin: string): string {
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};

  function requested(constraints) {
    var features = [];
    if (constraints && constraints.video) features.push("camera");
    if (constraints && constraints.audio) features.push("microphone");
    return features;
  }

  function report(features) {
    if (features.length === 0) return;
    try {
      window.parent.postMessage(
        { source: "p5stage-sketch", kind: "media-used", features: features },
        TARGET
      );
    } catch (e) {
      /* 知らせが届かなくても作品は動く (撮影の答えは「使っていない」のまま) */
    }
  }

  function watch(owner, name) {
    if (!owner || typeof owner[name] !== "function") return;
    var original = owner[name];
    owner[name] = function () {
      report(requested(arguments[0]));
      return original.apply(this, arguments);
    };
  }

  watch(navigator.mediaDevices, "getUserMedia");
  // 古い名前 (コールバックで答える)。残っているブラウザがある。
  watch(navigator, "getUserMedia");
  watch(navigator, "webkitGetUserMedia");
  watch(navigator, "mozGetUserMedia");
})();
</script>`;
}

/**
 * 上演で canvas の指定を固定し、違う値を指定した作品があれば親 (ランナー) へ知らせる
 * (#1334 / ADR 0081 決定 7)。cast の上演でだけ差し込む。
 *
 * - **画素密度を 1 にする。** `devicePixelRatio` を 1 に見せ、p5 の `pixelDensity(値)` は 1 で
 *   呼ぶ。仮想キャンバスと canvas の画素が、操作する画面によらず一致する。`createGraphics` の
 *   canvas は作品の中で使う絵なので触らない
 * - **WebGL の `preserveDrawingBuffer` を `true` にする。** `false` の canvas は、描いた直後の
 *   ほかの窓からは黒く読める (#521)
 *
 * p5 が現れるのを待つ形は {@link modelFormatNoticeScript} と同じ。ES module の p5 は
 * `window.p5` を置かないので、`pixelDensity(値)` の呼び出しは固定できない。画素が増えるだけで、
 * 映像は合わせ方のとおりに映る。
 */
export function projectionBridgeScript(runnerOrigin: string): string {
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};
  var reported = {};

  function report(setting) {
    if (reported[setting]) return;
    reported[setting] = true;
    try {
      window.parent.postMessage(
        { source: "p5stage-sketch", kind: "canvas-fixed", setting: setting },
        TARGET
      );
    } catch (e) {
      /* 知らせが届かなくても、固定は効いている */
    }
  }

  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    get: function () { return 1; },
  });

  var getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attributes) {
    if (!/^(experimental-)?webgl2?$/.test(type)) {
      return getContext.apply(this, arguments);
    }
    if (attributes && attributes.preserveDrawingBuffer === false) {
      report("preserveDrawingBuffer");
    }
    return getContext.call(
      this,
      type,
      Object.assign({}, attributes, { preserveDrawingBuffer: true })
    );
  };

  var wrapped = null;
  function wrap() {
    var prototype = typeof window.p5 === "function" ? window.p5.prototype : null;
    if (!prototype || prototype === wrapped) return;
    var original = prototype.pixelDensity;
    if (typeof original !== "function") return;
    var p5 = window.p5;
    wrapped = prototype;
    prototype.pixelDensity = function (density) {
      if (typeof density !== "number" || !(this instanceof p5)) {
        return original.apply(this, arguments);
      }
      if (density !== 1) report("pixelDensity");
      return original.call(this, 1);
    };
  }

  document.addEventListener("load", wrap, true);
  window.addEventListener("load", wrap);
  window.addEventListener("p5Ready", wrap);
})();
</script>`;
}

/**
 * 上演の作品が外部のサーバと通信したことを知らせる (#835)。通信が切れると続けられないかも
 * しれない作品を、開演の前に見分けるためのもの。通信は止めない。
 *
 * スクリプトと CSS の読み込みは知らせない — 始めに 1 度読めば、後で通信が切れても動く
 * (p5.js の CDN がこれに当たる)。作品の Worker の中の通信は、ここからは見えない。
 */
export function networkBridgeScript(runnerOrigin: string): string {
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};
  var LOADED_ONCE = { script: true, link: true, css: true };
  var reported = {};

  function report(value) {
    try {
      var url = new URL(value, document.baseURI);
      if (!/^(https?|wss?):$/.test(url.protocol)) return;
      if (url.host === new URL(TARGET).host || reported[url.host]) return;
      reported[url.host] = true;
      window.parent.postMessage(
        { source: "p5stage-sketch", kind: "external-host", host: url.host },
        TARGET
      );
    } catch (e) {
      /* 知らせが届かなくても、作品はそのまま動く */
    }
  }

  if (typeof PerformanceObserver === "function") {
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) {
        if (!LOADED_ONCE[entry.initiatorType]) report(entry.name);
      });
    }).observe({ type: "resource", buffered: true });
  }

  // つなぎ続ける通信は、上の記録に出ない。
  ["WebSocket", "EventSource"].forEach(function (name) {
    var Native = window[name];
    if (typeof Native !== "function") return;
    window[name] = new Proxy(Native, {
      construct: function (target, args, newTarget) {
        report(args[0]);
        return Reflect.construct(target, args, newTarget);
      },
    });
  });
})();
</script>`;
}
