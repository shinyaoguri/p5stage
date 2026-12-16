# 0074: 進める順番は GitHub Milestone で持ち、roadmap.md は方針だけを書く

## 状態

採用 (2026-12-10)。#495 で決めた。

## 文脈

`CLAUDE.md` と ADR 0054 の文脈は「進捗と課題は個別の Issue に積み、どれから進めるかは
`docs/roadmap.md` が並べる」としていた。ところが実際の roadmap.md (213 行) で並べていたのは
v1 までのフェーズで、その大半は「何をなぜそう作ったか」の経緯だった。同じことは ADR・Issue・Release にも
書いてある。この先については「v2 以降 (順不同・未計画)」と、スタジオの残り 1 件しか書いていなかった。

その結果、次の 2 つが起きていた。

1. **未完了の Issue 30 件のうち、ほとんどがどこにも並んでいない。** Milestone は 0 件で、ラベルは
   ほぼ `enhancement` だけ。次のタスクを選ぶとき (人もエージェントも) に頼れる順番が無い
2. **機能の PR が毎回 roadmap.md の経緯を書き足す。** 「後に #359 で取り除いた」のように、
   ADR と Issue に既にある経緯を写すので、同期の手間ばかりかかる

置き場の候補は 3 つあった。

- **roadmap.md のまま書き足す**: Issue との対応を手で保つことになり、上の 2 がそのまま残る
- **GitHub Projects (v2)**: ボードと独自の欄 (優先度・期間) を持てる。ただし読むのに
  `read:project` の権限が要り、今のエージェントの `gh` からは読めない。個人開発の規模では欄も持て余す
- **GitHub Milestone**: Issue に直接付き、`gh issue list --milestone` で読める。
  `repo` の権限で足りるので CI からも読める。並び順の欄は無い

## 決定

1. **進める順番と進み具合は Milestone で持つ。** 未完了の Issue は、どれか 1 つの Milestone に入れる。
   例外は `dependencies` ラベル (依存の追随) と `freshness` ラベル (週次 workflow の自動起票) だけ。
   起票したら、その場で Milestone を付ける。まだ順番を決めない構想は「v2 以降」に入れる
2. **Milestone の並び順は roadmap.md に書き、各 Milestone の説明文の先頭にも写す** (「並び 1」など)。
   GitHub に並び順の欄が無いため。期日を仮に置いて並びの代わりにすることはしない
   (守る気の無い期日は、期日として読まれて誤解を招く)
3. **roadmap.md には、めったに変わらないものだけを書く**: 原則・済んだフェーズ (完了条件と主な ADR)・
   Milestone の並びとその理由・v2 以降の構想・リスクと備え。経緯の細部は ADR・Issue・Release に任せ、
   機能の PR では roadmap.md を書き換えない。書き換えるのは Milestone を足す・閉じる・並べ替えるときだけ
4. **Milestone の中での順番は付けない** (優先度ラベルも足さない)。困ってから決める
5. **検査は週次の freshness に置く** (`scripts/check-issue-milestones.mjs`)。Milestone の無い未完了の
   Issue を挙げて、freshness の Issue へ報告する。PR の `ci-gate` には入れない。Issue の状態は
   PR の diff と関係なく変わるので、PR を止めても直らない

## 関係する ADR

- ADR 0054 (PR は必ず Issue に紐づける): 矛盾しない — 決定はそのまま。文脈の括弧書き「どれから進めるかは
  `docs/roadmap.md` が並べる」だけをこの ADR で置き換えた (ADR 0054 に追記で印を付けた)
- ADR 0049 (版は日次で本番に出た SHA にタグを打つ): 矛盾しない — Milestone は版と結び付けない。
  Milestone を閉じてもタグや Release は打たない
- ADR 0023・0038・0043 (有料プラン・クリエイターの収益化・スタジオ): 矛盾しない — roadmap.md の
  「v2 以降」は引き続きこれらを指す。決定の中身には触れない
- ADR 0000 (設計判断は ADR に残す): 矛盾しない — 並び順を変える理由が設計判断級なら、ADR に残す
- 「Milestone」「順番」: ほかに当たる ADR は無し (`npm run adr:related -- roadmap Milestone 順番 優先`)

## 影響

- Milestone を 5 つ作った: 公開準備の残り (並び 1)・デザインシステム (並び 2)・スタジオ (並び 3)・
  開発基盤 (並行)・v2 以降 (未計画)。未完了の Issue はすべてどれかに入れた
- `docs/roadmap.md` を書き直し、`CLAUDE.md`・`docs/development.md`・Issue テンプレートの案内を直した
- `.github/workflows/freshness.yml` が週次で Milestone の無い Issue を拾う
- 次のタスクを選ぶ道具 (repo-standards の next-task スキル) が Milestone の並びを手掛かりにするかどうかは、
  そのプラグインのリポジトリで別に決める

## 追記 (2026-12-16): 次の Issue を選ぶ手順の置き場 (#792)

「影響」の最後で別に決めるとしていた、次のタスクを選ぶ道具との分担を決めた。

- 汎用の手順 (進行中の作業を集める・着手印を付け外しする) は共通の配布元の `next-task` スキルが持ち、
  このリポジトリには複製しない。固有のスキルも置かない
- このリポジトリ固有の基準 (Milestone の並び・「開発基盤」は並行・着手印と進行中の PR を避ける) は
  `AGENTS.md` の「次に着手する Issue の選び方」とこの ADR が指す `docs/roadmap.md` を正本にする。
  スキルの無いツールも同じ節の手順をたどる
