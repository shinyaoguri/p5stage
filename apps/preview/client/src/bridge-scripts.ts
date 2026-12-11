/**
 * スケッチ文書へ差し込むブリッジスクリプト。
 *
 * ここで作る文字列は**スケッチ文書の中で**動く。ランナーとスケッチはどちらも
 * preview オリジンなので (ADR 0007)、両者の postMessage は同一オリジン間の通信になる。
 * 本体まで届けるのはランナーの役目で、ブリッジは親 (= ランナー) までしか知らない。
 */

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
 */
export function consoleBridgeScript(runnerOrigin: string): string {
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

  function send(level, args) {
    try {
      window.parent.postMessage(
        {
          source: "p5stage-sketch",
          level: level,
          message: Array.prototype.map.call(args, stringify).join(" "),
          timestamp: Date.now(),
        },
        TARGET
      );
    } catch (e) {
      /* 転送に失敗してもスケッチの実行は続ける */
    }
  }

  LEVELS.forEach(function (level) {
    var original = console[level] ? console[level].bind(console) : null;
    console[level] = function () {
      if (original) original.apply(null, arguments);
      send(level, arguments);
    };
  });

  window.addEventListener("error", function (event) {
    var where = event.lineno ? " (line " + event.lineno + ")" : "";
    send("error", [String(event.message) + where]);
  });

  window.addEventListener("unhandledrejection", function (event) {
    send("error", ["Unhandled promise rejection: " + stringify(event.reason)]);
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
            "スクリプトを読み込めませんでした: " + src +
              (isModule
                ? " (このファイルか、ここから import しているファイルが見つかりません)"
                : ""),
          ]);
        } else if (isModule) {
          send("error", [
            "module を読み込めませんでした (import しているファイルが見つかりません)",
          ]);
        }
        return;
      }
      if (tag === "link" && /\bstylesheet\b/i.test(target.rel || "")) {
        send("error", [
          "スタイルシートを読み込めませんでした: " + target.getAttribute("href"),
        ]);
      }
    },
    true
  );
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
export function shortcutBridgeScript(runnerOrigin: string): string {
  return `<script>
(function () {
  var TARGET = ${serializeForScript(runnerOrigin)};

  function actionFor(event) {
    if (event.isComposing || event.keyCode === 229) return null;
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
    if (event.key === "Enter") return "run";
    var backslash =
      event.key === "\\\\" || event.key === "\\u00a5" || event.code === "IntlYen";
    if (event.shiftKey) {
      return backslash || event.key === "|" ? "toggle-split" : null;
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
