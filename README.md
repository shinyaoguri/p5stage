# p5stage

[p5.js](https://p5js.org/) のスケッチをブラウザで書いて、動かして、共有するためのプラットフォーム。
GitHub / Gist との連携、バージョン管理、ライブコーディングを特徴にする。

> **開発中です。** 現在 Phase 1 (エディタコア) を実装しており、まだ一般に使える状態ではありません。
> 個人で開発しているプロジェクトです。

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

- [開発ガイド](docs/development.md) — セットアップ・コマンド・E2E・マージ運用
- [デプロイと運用](docs/operations.md) — デプロイ・Worker の secret・頻度の上限
- [要件](docs/requirements.md) / [ロードマップ](docs/roadmap.md) / [設計判断 (ADR)](docs/decisions/)
- [貢献について](CONTRIBUTING.md)
- [脆弱性の報告](SECURITY.md) (公開の Issue には書かないでください)

## ライセンス

[AGPL-3.0](LICENSE)。公開の経緯とライセンス選択の理由は
[ADR 0022](docs/decisions/0022-open-sourcing-the-repository.md)、課金の原則は
[ADR 0023](docs/decisions/0023-what-we-charge-for.md) にあります。
