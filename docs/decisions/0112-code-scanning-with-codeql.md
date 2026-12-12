# 0112: コードスキャンは CodeQL をワークフローで回し、ゲートには入れずアラートで見る

## 状態

採用 (2026-12-12)。#733 で決めた。

## 文脈

リポジトリに静的なセキュリティ解析 (code scanning) が無かった。GitHub の CodeQL の default setup は
未設定で、ワークフローも解析の履歴も無かった。リポジトリは公開 (ADR 0022) なので、CodeQL は無料で使える。

p5stage は他者のコードを実行するが、その実行は別オリジンの iframe に閉じている (要件 5.1・ADR 0007)。
そのため解析で守る価値があるのは次の 2 つになる。

- **本体 (`apps/web`) 側の欠陥**: 作品のメタデータや利用者の入力を経由した XSS・オープンリダイレクト・
  Worker でのリクエストの扱い
- **GitHub Actions の設定**: 外部の入力によるスクリプト注入・権限の広げすぎ・シークレット
  (`CLOUDFLARE_API_TOKEN`・`GYAZO_ACCESS_TOKEN` など) の露出

CodeQL の `javascript-typescript` と `actions` のクエリは、この両方を対象にしている。

決めるべきは 4 点 — 設定をどこに置くか / 結果で PR を止めるか / いつ走らせるか / 何を外すか。

## 決定

1. **Advanced setup にし、設定は `.github/workflows/codeql.yml` に置く。** default setup は
   リポジトリの設定画面だけで有効にできるが、その設定はリポジトリの外にあって差分が残らない。
   ワークフローなら、起動の条件や除外するパスを PR で見て変えられる
2. **`ci-gate` に入れず、required にもしない。** 結果は Security タブのアラートと、PR の
   Code scanning の注釈で見る。解析には誤検知があり、それで PR が止まると、可逆な変更を CI green で
   自動マージする運用 (docs/development.md「マージ運用」) が詰まる。required check を `ci-gate`
   1 本に集約している理由 (条件付きで skip されるジョブを required にすると永久 pending になる) とも
   ぶつからない。対応が要るアラートは、ほかの課題と同じく Issue に積んで Milestone で並べる
3. **main 向けの PR・main への push・週次で走らせる。** 言語は `javascript-typescript` と `actions`。
   どちらもビルドせずにソースから解析する (`build-mode: none`)。週次はコードが変わらなくても、
   CodeQL のクエリの更新で新しく見つかるものを拾うため。クエリスイートは既定 (default) のままにする。
   `security-extended` は誤検知が増えるので、既定のアラートの出方を見てから判断する
4. **生成物と、本番にデプロイされないコードを外す。** `worker-configuration.d.ts` とビルド出力
   (`dist/`)、手元の開発サーバに置くサンプル作品 (`scripts/samples`)、cast の試作 (`scripts/spikes`)。
   テストのコード (`apps/*/test`・`e2e`) はひとまず外さない。誤検知がそこに偏るようなら外す

## 影響

- PR ごとに CodeQL の 2 つのジョブが走る。Actions は公開リポジトリなので無料 (ADR 0022)
- `github/codeql-action` は dependabot の `github-actions` の更新対象に入る
- 初回の解析で出たアラートは、対応が要るものを個別の Issue に起票する

## 関係する ADR

`npm run adr:related -- CI セキュリティ ワークフロー` で下調べした。

- ADR 0022 (リポジトリを公開する。secret scanning と push protection で予防に寄せる): 矛盾しない —
  公開で無料になった Actions の枠を使い、秘密の予防に加えてコードの欠陥も検出に回す
- ADR 0007 (実行 iframe を別オリジンに置く): 矛盾しない — 他者のコードの隔離はそのままで、解析は
  隔離の外にある本体とワークフローを見る
- ADR 0075 (本体の CSP): 矛盾しない — CSP は実行時に XSS の被害を抑える防御で、CodeQL はコードの
  段階で欠陥を見つける。どちらかで他方を置き換えない
- ADR 0054 (作業を Issue に紐づけ、`ci-gate` が検査する): 矛盾しない — `ci-gate` の中身は変えない。
  アラートへの対応も Issue に積む
- ADR 0100 (dependabot の minor / patch を自動で入れる): 矛盾しない — 入るかどうかは今までどおり
  `ci-gate` が決め、CodeQL の結果では止めない
