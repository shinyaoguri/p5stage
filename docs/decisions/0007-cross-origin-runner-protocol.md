# 0007: 実行 iframe を「別オリジンのランナー + 入れ子 srcdoc」で構成する

## 状態

採用 (2026-08-11)

## 文脈

要件 5.1 により、他者コードを実行する iframe は本体と別オリジンに置く。
移植元の canvastage はこの点が真逆の設計で、`iframe.srcdoc` +
`sandbox="allow-scripts allow-same-origin"` によって**実行フレームを親と同一オリジンにする**
ことを前提に組まれている。その前提の上に、次の仕組みが乗っている。

- `srcdoc` への HTML 文字列注入 (3 ファイルを 1 枚に合成)
- 2 枚の iframe を入れ替えるダブルバッファと、`load` イベント + `requestAnimationFrame`
  による「最初の 1 フレームが描けた」検知 (トランジションの初期フラッシュ防止)
- `contentWindow` の同一性比較によるコンソール送信元の照合
- `getUserMedia` の権限取得と、Web Audio の user activation の伝播

`srcdoc` の文書は**埋め込み側のオリジンを継承する**ため、本体から直接 `srcdoc` を使うと
実行フレームは本体オリジンになる。つまり canvastage の実行部分は、そのままでは移植できない。

一方、上記の仕組み自体は「iframe と、それを操作する文書が同一オリジンである」ことにのみ
依存していて、「**本体**と同一オリジンである」ことは本質的には要らない。

## 決定

実行環境を 2 段の iframe に分ける。

```
本体 (p5stage.org)
└─ iframe src="https://preview.p5stage.org/runner/"   ← クロスオリジン境界。postMessage のみ
   └─ ランナー文書 (preview オリジン)
      ├─ iframe srcdoc=...  ← スケッチ A (preview オリジンを継承)
      └─ iframe srcdoc=...  ← スケッチ B (ダブルバッファのもう 1 枚)
```

- **ランナー文書が合成・ダブルバッファ・トランジションを担う**。ランナーと入れ子 iframe は
  どちらも preview オリジンなので、canvastage が依存していた同一オリジンの仕組み
  (`srcdoc` 注入・`load` 検知・`contentWindow` 照合) を preview オリジンの内側でそのまま使える
- **本体 ⇄ ランナーの境界は postMessage 1 本に集約する**。双方向で `event.origin` と
  `event.source` を検証し、送信時は `targetOrigin` を明示する (`"*"` は使わない)
- ランナーに本体オリジンを教える経路は、preview Worker が配信時に
  `<meta name="p5stage-web-origin">` のプレースホルダを実値へ置換する。
  埋め込み元 (`frame-ancestors`) とあわせて二重に固定する
- ハンドシェイクは `ready` → `run` → `rendered` の ACK 方式にする。
  canvastage の「`load` + 1500ms 固定タイムアウト」は、遅い回線で誤発火する上に
  クロスオリジンでは意味を持たないため引き継がない
- 外側 iframe の属性は次のとおり。
  - `sandbox="allow-scripts allow-same-origin"` — `allow-same-origin` は
    「**preview オリジンとして扱う**」の意味であり、本体オリジンは与えない。
    これを外すと不透明オリジンになり `getUserMedia` も Storage API も使えない
  - `allow="autoplay; camera; microphone; midi; accelerometer; gyroscope; xr-spatial-tracking"` —
    Permissions Policy はクロスオリジンでも委譲できる
- **preview オリジンには Cookie・トークン・機微情報を一切置かない**。すべてのスケッチが
  この 1 オリジンを共有するため、スケッチ同士は互いの Storage を読める。
  隔離の境界は「本体 ⇄ preview」であって「スケッチ ⇄ スケッチ」ではない

マルチファイルの解決は次の 2 層で行う (canvastage の
`href="style.css"` / `src="sketch.js"` のリテラル一致置換は任意パスを扱えないため置き換える)。

1. **静的参照**: HTML 中の `href` / `src` のうち、スケッチ内のファイル名を指すものを
   ランナーが作る blob URL へ書き換える。ユーザーのコードは相対ファイル名のまま
2. **実行時参照**: `fetch` / `XMLHttpRequest` をブリッジで差し替え、同じファイル名への
   リクエストを blob URL へ振り替える (`loadJSON` / `loadStrings` / `loadShader` 用)

blob URL に寄せることで、HTML へのインライン展開で必要になる `</script>` / `</style>`
エスケープ問題が構造的に消える。Phase 3 のアセット (R2 の実体 + assets.json) も、
この解決層に「ファイル名 → 配信 URL」を足すだけで載る。

## 影響

- canvastage の実行系のうち、**同一オリジンに依存する部分はすべて preview 側へ移る**。
  本体側に残るのはプロトコルのクライアント (`PreviewHost`) だけになり、
  本体のコードは他者コードに触れない
- `srcdoc` を使う場所がランナー内に閉じるため、実行のたびに文書が完全に作り直される
  (グローバル状態のリークが無い) という canvastage の利点は維持される
- Web Audio の user activation はクロスオリジン子フレームへ伝播しない。
  `allow="autoplay"` の委譲で足りるかは実機検証が要る、として保留していたが、
  **足りることを実測で確認した** (#32)。本体側のクリックだけでスケッチの `AudioContext` が
  `running` で始まるため、「クリックで開始」の導線は置かない。`getUserMedia` も委譲で通る。
  効果を左右するのは 1 段目 (本体 → ランナー) の委譲だけで、2 段目は `srcdoc` が親の許可を
  継承する。検証は `e2e/permissions.spec.ts`
- iframe が 2 段になるぶん、初回のロードでラウンドトリップが 1 回増える。ランナーは本体の起動時に
  先読みして `ready` を返せる状態にしておく
- E2E は「別オリジンであること」を検証する。canvastage の
  `preview-origin.spec.ts` / `transition.spec.ts` は主張が逆なので書き直す

## 補足 (2026-08-15 / Phase 4-4a)

**プロトコルの版は「追加で上がる」ものとして扱い、本体は範囲で受ける。**

`ready` の `protocolVersion` は当初、本体の期待と**厳密一致**で見ていた。噛み合わない
組み合わせを黙って動かさないための判定だが、この形は**デプロイの順序と両立しない**。

CI はランナー (preview) を本体 (web) より先に出す。本体を先に出すと iframe の参照先が
欠けるからで、この順は変えられない。厳密一致のままランナーの版を上げると、ランナーが
出てから本体が追いつくまでの数分、`ready` がすべて弾かれて**全スケッチが動かなくなる**。
作品ページの HTML は `s-maxage=60` で配るので、エッジに残った古い本体が読み込まれる分だけ
止まる時間はさらに延びる。版を上げるたびに、機能とは無関係な停止が必ず起きる形になっていた。

- 本体が見るのは `MIN_RUNNER_PROTOCOL_VERSION` **以上かどうか**だけにする
  (`isSupportedRunnerVersion`)。断るのは古すぎるランナーで、新しいランナーは受ける
- これが成り立つのは、**知らないメッセージを両側が既に捨てている**ため
  (`parseHostMessage` / `parseRunnerMessage` は未知の型に null を返す)。型を足すだけの
  変更なら、古い側は「その機能だけ効かない」で済む
- したがって `PROTOCOL_VERSION` を上げる意味も変わる。上げるのは**足したこと**の記録で、
  最低版を上げるのは**既存のメッセージの意味を変えたとき**に限る。後者は本質的に
  非互換なので、そのときだけ「先に本体を出す」段取りが要る

Phase 4-4 (サムネイル) が版 3 で `capture` / `thumbnail` を足すが、この規則の下では
ランナーが先に出ても本体が先に出ても実行は止まらない。サムネイルが撮れない時間が
数分あるだけで、それは画面上何も起きないのと同じに見える。

## 追記 (2026-12-11): preview を本体と別のプロセスに分ける (#527)

本体 (`p5stage.org`) と preview (`preview.p5stage.org`) は別オリジンだが**同じサイト**なので、
Chrome はそのままでは両者を同じプロセス・同じイベントループに載せる。作品が `while (true) {}` に
入ると、エディタの画面まで固まり、書き直すことも保存することもできなかった。

**preview のすべての応答に `Origin-Agent-Cluster: ?1` を付ける** (`apps/preview/src/headers.ts`)。
明示して別のエージェントクラスタを求めると、Chrome は preview をプロセスごと分ける (cast の試作 #520、
ADR 0081)。

- ランナーと作品 (`srcdoc`) は同じオリジンのままなので、上の決定 (同一オリジンの iframe を操作する
  仕組み) はそのまま使える。本体との間は初めから postMessage だけで、変わらない
- 値は閲覧コンテキストグループの中で最初に読み込んだ文書に固定されるので、文書だけでなく
  スクリプト・見つからない応答にも同じ値を付ける
- `self.originAgentCluster` は判定に使えない。Chrome はヘッダが無くても既定でオリジン単位の
  クラスタにする (本体の文書でも true) が、それだけではプロセスは分かれない
- E2E (`e2e/cross-origin.spec.ts`) は、作品を無限ループにしても本体のイベントループが回り、
  エディタに打った文字が出ることを見る。ヘッダを外すとこのテストは落ちる

救えないこと (E2E の上で確かめた。chromium):

- 固まった後に「実行」で作り直しても、作品は動かない。実行の指示を受けるランナーが、作品と同じ
  イベントループで止まっているため
- ページを読み込み直しても、同じタブでは固まったプロセスに戻って動かない (60 秒待っても)
- **新しいタブで開けば**すぐ動く (閲覧コンテキストグループが別になるため)
- WebKit (Safari 系) では、ヘッダがあっても本体ごと固まる (#520)

エディタの中で作品を止めて動かし直すには、cast の決定 5 (ADR 0081) と同じく読み込みのたびに
使い捨てのオリジンを振るしかない。固まったことを知らせて新しいタブへ案内する形と合わせて、
別の Issue で扱う。
