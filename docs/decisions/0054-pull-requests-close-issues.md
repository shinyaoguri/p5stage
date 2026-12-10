# 0054: PR は必ず Issue に紐づけ、紐づかない PR を `ci-gate` で止める

## 状態

採用 (2026-12-07)。#372 で決めた。

## 文脈

作業の経過・判断・残タスクの置き場は Issue と PR に集めている (進捗と課題は個別の Issue に積み、
どれから進めるかは `docs/roadmap.md` が並べる)。「変更は Issue から始め、PR 本文の `Closes #N` で
閉じる」は慣習としてはほぼ守られていて、直近 30 件の merge 済み PR のうち 28 件が Issue を閉じて
いた。ただし検査が無いので、#358・#338 のように Issue の無い PR がすり抜ける。すり抜けた変更は、
なぜ入れたかを PR 本文にしか残さず、ロードマップからも辿れない。

[mokume](https://github.com/mokume-metal/mokume) は、PR が Issue に紐づくことを必須チェックで
判定し、例外は `no-issue` ラベルだけにしている (`scripts/review-gate.sh`)。同じ保証を、p5stage の
ゲート構成 (必須チェックは `ci-gate` 1 本) のまま入れる。

## 決定

1. **変更は Issue から始める。** 対応する Issue が無ければ先に起票してから着手し、PR 本文に
   `Closes #N` を書く (コミット側ではない — squash で GitHub に届かない)
2. **判定は GitHub が作った紐づけ (`closingIssuesReferences`) を読む。** 本文を正規表現で照合すると、
   コードスパンに入れた `Closes #N` や説明文の例まで通してしまう。このリポジトリの Issue を閉じる
   紐づけだけを数え、他リポジトリの Issue (`Closes owner/repo#N`) は数えない
3. **例外は 2 つだけ**: `no-issue` ラベル (Issue を閉じない例外 PR。作成と同時に付ける) と、
   dependabot の PR (依存の更新は Issue から始まらない)
4. **判定は `ci-gate` ジョブのステップに置く** (`scripts/check-pr-issue.mjs`)。必須チェックを
   足さないので ruleset は変えない。`verify` ではなく `ci-gate` に置くのは、e2e を待った後に走る
   ため、PR 作成直後に付けたラベルや本文の修正を再実行なしで反映できるから。それより後の修正は、
   PR タイトルの検査と同じく CI を再実行して反映する

mokume が持つ残りの仕組み (完了条件のトリアージラベル `verify: triaged`、着手プランの Issue への投稿の
強制、作法の検査だけを別の必須チェック `pr-gate` に分けること) は持ち込まない。防ぐべき実害が、まだ
p5stage では起きていない。

## 関係する ADR

- ADR 0049 (版は日次で本番に出た SHA にタグを打つ): 矛盾しない — 上げ幅は PR タイトルから決まり、
  Issue の紐づけとは独立。`release:now` ラベルとも `no-issue` は重ならない
- ADR 0022 (リポジトリを公開する。fork の PR でも `ci-gate` は緑になる): 矛盾しない — 判定に
  要るのは PR を読む権限だけで、fork の PR にも渡る読み取りのトークンで足りる。外部の人の PR にも
  Issue を求めるが、CONTRIBUTING.md が元々「大きな変更は先に Issue で相談」を求めている
- 「Issue」「ci-gate」「ラベル」: ほかに当たる ADR は無し

## 影響

- `ci-gate` の判定に「PR が Issue に紐づいているか」が加わる。紐づかない PR は直し方を出して赤になる
- PR テンプレートの冒頭に `Closes #` の行を置き、`CONTRIBUTING.md`・`CLAUDE.md`・
  `docs/development.md` に書く
- 本文やラベルを CI の完了後に直したときは CI を再実行する (edited / labeled で CI を起こさない)

## 追記 (2026-12-10): 「どれから進めるか」の置き場を Milestone に移した (#495)

文脈の括弧書き「どれから進めるかは `docs/roadmap.md` が並べる」は **ADR 0074** で置き換えた。
進める順番は GitHub の Milestone が持ち、roadmap.md は Milestone の並びとその理由だけを書く。
この ADR の決定 (PR は Issue に紐づける・`ci-gate` で検査する) は変わらない。
