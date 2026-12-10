# 0094: 並行マージの組み合わせは、main が進んだ時点で開いている PR を検査し直して止める

## 状態

採用 (2026-12-11)。#611 で決めた。前提の「Organization へは移さず、個人のリポジトリでできる手当てを
やり切る」と移行の条件は #608 で決めた。ADR 0061 (番号の重複だけを見る numbering-guard) を一般化して
置き換える。

## 文脈

ruleset `main-protection` は strict (Require branches to be up to date) が false なので、PR の
`ci-gate` は「分岐した時点の main + PR」で通ればマージされる。並行するセッションが auto-merge で次々に
入れる運用 (12/08〜12/10 で 1 日 14 → 20 → 55 本) では、互いを知らない 2 本の PR がそれぞれ green でも、
合わさった main を誰も検査していない。

- #378: ADR・マイグレーションの番号が重複した → ADR 0061 の numbering-guard で手当てした
- #442: stylelint の移行待ちの一覧が古いまま main に残った (#436 と #439)。main が赤のあいだ
  (37 分)、以後のすべての PR の `lint / typecheck / test / build` も落ちた

#608 で main の CI の失敗 (直近 100 回で 6 回) を切り分けると、組み合わせが原因なのは #442 の 1 回で、
残りの 5 回は e2e の揺れだった。組み合わせの事故はまれだが、起きると並行する PR がすべて止まる。

選択肢は次のとおりだった。

- **merge queue**: マージの直前に「その時点の main + PR」で `ci-gate` を回せる。ただし Organization の
  リポジトリでしか使えず、#381 で個人のアカウントのまま続けると決めている。さらに e2e の揺れが多い
  いまは、揺れのたびに PR が queue から外れ、後続も組み直しになる (#601)
- **strict**: PR の CI は中央値 20 分かかる。55 本/日では、main が進むたびに最新へ追従し直す待ちが
  連鎖して回らない (ADR 0061 の検討と同じ)
- **numbering-guard を型ごとに増やす**: 型 (番号・一覧・型の合わない呼び出し…) ごとに専用の突き合わせを
  書くことになり、仕組みが増え続ける

## 決定

1. **main への push のたびに、開いている PR を新しい main と合わせて検査し直す。**
   `merge-recheck` ワークフローが、main 向けで draft でなく同じリポジトリから出た PR ごとに
   (matrix・同時 6 本まで)、main の SHA に PR の head を merge した作業ツリーで
   `scripts/recheck-merged.sh` を回す。paths では絞らない (どの変更も組み合わせで壊しうる)
2. **回すのは verify と同じ決定論的な検査だけで、e2e は回さない。**
   lint / lint:css / check:style-suppressions / format:check / check:numbering / check:adr /
   typecheck / test / build (依存の導入を含む)。e2e は揺れで PR を止めるので外す (#601)。一覧は
   スクリプトが持ち、verify との漂流は `scripts/test/merge-recheck.test.ts` が見る
3. **main だけでも落ちる検査は PR のせいにしない。** 合わせた形で落ちた検査を main だけで回し直し、
   main だけなら通る検査があるときに限り、その PR が組み合わせで壊していると判定する。main 自身の
   故障は main の CI が赤くなるので、開いている PR の auto-merge を一斉に外すことはしない。
   merge で衝突する PR は GitHub がマージを止めるので検査しない
4. **処置は ADR 0061 と同じ。** 判定された PR の auto-merge を外し、head SHA 付きのマーカーで
   コメントする (同じ head への指摘は繰り返さない)。ワークフローは required にしない。検査の後に
   head が進んだ・閉じた PR には何もしない (新しい head は自分の CI が今の main と合わせて走る)
5. **PR のコードを動かすジョブに書き込みの権限を持たせない。** `recheck` は `contents: read` だけで
   `persist-credentials: false`。処置する `act` は PR のコードを checkout せず、`recheck` の出力
   (artifact など) も読まない。GitHub が記録したジョブとステップの結論と名前 (名前は main の
   ワークフロー定義が決める) だけを jobs API で読み、検査のステップ自体が落ちたときだけ PR のせいにする。
   fork の PR は対象にしない。`act` の権限は `contents: write`・`pull-requests: write`・`actions: read`。
   GITHUB_TOKEN で auto-merge を外すには `contents: write` が要る (read では外す段階で落ち、
   numbering-guard はこれで #610 を止められなかった — #615 / #617)。auto-merge を外せなくても
   コメントは付け、手で外すよう求めたうえでジョブを失敗させる
6. **numbering-guard (ADR 0061) は廃止する。** `check:numbering` は再検査に含まれるので、番号の
   重複も同じ仕組みで止まる。仕組みを 1 つに保ち、同じ PR に 2 通のコメントが付くのを避ける。
   番号のときの直し方は新しいコメントに書く
7. **新しい main が来たら古い実行は取り消す** (concurrency を 1 グループにして `cancel-in-progress`)。
   新しい実行が開いている PR をすべて検査し直すので、古い main での判定は要らない

### Organization へ移して merge queue を使う条件 (#608)

**前提**: #601 (e2e の揺れを数えて隔離する) とこの ADR の仕組みが入っていて、main の push で揺れに
よる失敗がまれになっていること。揺れが多いまま queue を入れると、マージが止まる回数が増えるだけになる。

前提を満たしたうえで次のどれかが起きたら、#381 を開き直して移行に進む。

1. **静的検査で拾えない組み合わせ事故が続く**: e2e や実行時の振る舞いでしか分からない組み合わせで
   main が壊れた回が、30 日で 2 回以上ある
2. **再検査が追いつかない**: 再検査の待ちや取りこぼしの窓 (下) で auto-merge が外れる・main が壊れる
   回が日常になる
3. **協力者が増え、権限を分けたくなる** (#381 の条件)

組み合わせの事故は、直す Issue か PR にラベル `semantic-conflict` を付けて数える
(`gh issue list --label semantic-conflict --state all`)。

## 却下した案

- **PR のコードと処置を 1 つのジョブにまとめる**: `GITHUB_TOKEN` を環境変数やチェックアウトに
  渡さなくても、同じジョブで動くコードはランナーの記憶から書き込みのトークンを読み出しうる。
  ジョブを分ける手間は小さい
- **落ちた検査の名前を artifact で act へ渡す**: artifact は PR のコードが書けるので、処置の対象や
  本文を偽られうる。名前はジョブの summary とログに残し、コメントからはジョブへリンクする
- **auto-merge が掛かった PR だけを検査する**: green の PR に後から auto-merge を掛けると、その場で
  マージされる。掛かっていない PR も検査してコメントしておけば、掛ける前に気付ける

## 影響

- main が進むたびに、開いている PR の本数だけジョブが走る (1 本あたり 2 分前後: npm ci と検査で
  1 分強)。public なので Actions は無料 (ADR 0022)。同時実行は 6 本までに抑え、PR の CI に枠を残す
- 止めるまでの時間は、numbering-guard の数十秒から 2〜3 分に延びる。片方がマージされてから再検査が
  終わるまでに、もう片方の CI (中央値 20 分) が終わってマージされる場合は防げない。そのときは
  今までどおり main の CI が落ち、deploy が止まる
- 組み合わせで落ちた PR の `recheck` ジョブは赤くなり、`Merge recheck` の実行も赤く見える。
  これは「止めた PR がある」印で、main が壊れた印ではない
- ruleset は変えない (strict は false のまま、required は `ci-gate` 1 本)

## 関係する ADR

- ADR 0061 (番号の重複は、main が進んだ時点で重複した PR の auto-merge を外して止める): 覆す —
  番号に限っていた突き合わせを、verify の決定論的な検査すべてへ一般化して置き換える
  (処置の形 = auto-merge を外す・head ごとに 1 度コメント・required にしない、は引き継ぐ)
- ADR 0054 (PR は必ず Issue に紐づけ、紐づかない PR を `ci-gate` で止める): 矛盾しない —
  required check を `ci-gate` 1 本に保つ方針どおり、このワークフローは required にしない
- ADR 0022 (リポジトリを公開する): 矛盾しない — public なので、main が進むたびに PR の本数だけ
  ジョブを走らせても費用は掛からない
- 「auto-merge」「ruleset」「マージ」: ほかに同じ論点の ADR は無い
