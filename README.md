# p5stage

> [!WARNING]
> **p5stage は開発中です。** 一般公開の前で、機能・画面・URL・データの持ち方を予告なく変えることがあります
> (破壊的変更を含みます)。
>
> - [p5stage.org](https://p5stage.org) 上の作品ページ・URL・設定は、移行なしで変わったり消えたりすることがあります。
>   保存した作品のコードは、保存先の GitHub Gist に残ります
> - 版は v0.x で、版の間の互換性は約束していません。コードを参考にしたりフォークしたりするときは、
>   特定のリリースかコミットに固定してください
>
> 個人で開発しているプロジェクトです。

[p5.js](https://p5js.org/) のスケッチをブラウザで書いて、動かして、共有するためのプラットフォーム。
GitHub / Gist との連携、バージョン管理、ライブコーディングを特徴にする。

## しくみ

| ワークスペース | 役割 | 本番 |
|---|---|---|
| `apps/web` | 本体 (エディタ・作品ページ・API) | https://p5stage.org |
| `apps/preview` | スケッチを実行する iframe の配信元 | https://preview.p5stage.org |
| `packages/shared` | 両者が使う共有定義 | — |

他の人が書いたコードを安全に動かすため、スケッチの実行環境は本体とは別のオリジンに分けています。

## 手元で動かす

```bash
npm ci
npm run dev           # 本体 http://localhost:4321
npm run dev:preview   # 実行環境 (エディタを使うときは両方起動する)
```

ログインや保存を試すための設定、テストの回し方は [開発ガイド](docs/development.md) にあります。

## ドキュメント

- [3 つの環境の使い分け](docs/environments.md) — 本番・Beta・Dev の違い、作品の保存先、版の確かめ方
- [開発ガイド](docs/development.md) — セットアップ・コマンド・E2E・マージ運用
- [クラウドのセッションで進める](docs/cloud-sessions.md) — Claude Code のクラウド環境で手元と違う所
- [デプロイと運用](docs/operations.md) — デプロイ・Worker の secret・頻度の上限
- [要件](docs/requirements.md) / [ロードマップ](docs/roadmap.md) / [設計判断 (ADR)](docs/decisions/)
- [貢献について](CONTRIBUTING.md)
- [脆弱性の報告](SECURITY.md) (公開の Issue には書かないでください)

## ライセンス

[AGPL-3.0](LICENSE)。公開の経緯とライセンス選択の理由は
[ADR 0022](docs/decisions/0022-open-sourcing-the-repository.md)、課金の原則は
[ADR 0023](docs/decisions/0023-what-we-charge-for.md) にあります。
