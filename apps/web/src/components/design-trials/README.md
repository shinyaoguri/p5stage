# 見本帳の「試行」の節に並べる案

見た目の判断は、実装の前にここへ 2〜3 案を並べて、面の Issue のコメントで選ぶ
([ADR 0114](../../../../../docs/decisions/0114-design-trials-before-implementation.md))。
並べた案は本番の `/design#trials` に出るので、スマホを含めどの端末からでも触って比べられる。

## 置き方

1 つの面を 1 ファイル `<id>.astro` に書く (`<id>` は英小文字とハイフン)。`pages/design.astro` が
このディレクトリの `*.astro` をすべて拾って「試行」の節に並べるので、`design.astro` は触らない。

```astro
---
import DesignTrial from "../DesignTrial.astro";
import DesignTrialOption from "../DesignTrialOption.astro";
---

<DesignTrial id="search-entry" surface="検索の入口" issue={123}>
  <DesignTrialOption label="A" title="ヘッダーに常に入力欄を出す">
    <!-- 本物のクラス・トークンで描く -->
  </DesignTrialOption>
  <DesignTrialOption label="B" title="虫眼鏡のボタンから開く" note="狭い幅で帯が詰まらない">
    <!-- … -->
  </DesignTrialOption>
</DesignTrial>
```

- 案の中身は本物のクラス (`button`・`chip`・`field` など) とトークン (`var(--…)`) で描く。案だけの CSS は
  このファイルの `<style>` に置く (Astro がファイルに閉じ込める)。stylelint の線 (ADR 0064) はここにも当たる
- 案を積む面の Issue の番号を `issue` に入れる。Issue のコメントからは `/design#trial-<id>` で直接開ける
- 案を並べる PR は、面の Issue のサブ Issue を閉じる (面の Issue は採用で閉じる。ADR 0114 決定 3)

## 消し方

案を選んだら、選んだ案を実装する PR でこのファイルを消す。見本帳に残るのは確定した部品とトークンだけ。
