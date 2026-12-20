# 1155: Dev・Beta の実行先と配信先を p5stage.org 直下に置く

## 状態

採用 (2026-12-20)。#1155 で決めた。実際の開設前に #1147 で DNS・TLS・配信先を確認する。

## 文脈

ADR 1146 の配置では、作品ごとに変わる実行先に `*.dev.p5stage.org` と
`*.beta.p5stage.org` をカバーする証明書が必要だった。Cloudflare の通常の
[Universal SSL](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/)
はゾーン直下の1階層までをカバーする。固定名には
[Workers Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
の個別証明書を使えるが、ワイルドカードは指定できない。実行先を作品別・上演別に
分離したまま、多階層用の証明書の追加契約を避けたい。

## 決定

1. 本体は `dev.p5stage.org` と `beta.p5stage.org` のまま。ほかの役割は
   `cast-dev.p5stage.org`、`s-{key}-beta.p5stage.org` のように、先頭のラベルの末尾に
   環境名を付ける。本番の URL、OAuth の戻り先、Worker 名や binding は変えない。
2. DNS は既存のプロキシ付き `*.p5stage.org` と固定名を使う。
   [Workers Routes](https://developers.cloudflare.com/workers/configuration/routing/routes/)
   では本体・素材・Cast の完全一致のホストを web に、`*-dev.p5stage.org/*` と
   `*-beta.p5stage.org/*` をそれぞれの preview に割り当てる。既存の
   `*.p5stage.org/*` は本番 preview に残す。より具体的なルートが優先されることを
   [運用ガイド](../operations.md#環境別の設定を検査する) の手順で確認する。
3. 末尾が一致するだけではランナーを配らない。preview は共有の実行先か、正しい役割・
   26文字の鍵・環境名を持つオリジンだけを受け付ける。作品と共有の実行先は同じ環境の本体、
   上演の実行先は同じ環境の Cast だけを親として許す。許す親の完全なオリジンを
   `frame-ancestors` とランナーの `postMessage` の相手に共用する。

## 影響

親の `frame-src` にある `https://*.p5stage.org` は他環境の実行先も含む。環境の区別は
親の指定だけに頼れない。各環境のランナー側での拒否と、送受信時のオリジン照合を維持する。
新しい固定名に `-dev` / `-beta` を使う場合も、意図した Worker に届くように個別 Route を確認する。

## 関係する ADR

- ADR 1146 の決定 3 のホストの階層を覆す。追加のワイルドカード証明書を避け、環境別の設定ファイルは維持する。
- ADR 1145 の決定 2 の CSP の扱いを具体化する。親と子の制約を組み合わせ、環境をまたぐ埋め込みを防ぐ。
- ADR 0007・0008・0014・0075・0081・0103 と矛盾しない。本体・素材・Cast・実行先の別オリジンと、用途ごとの通信相手を維持する。
- ADR 0107 と矛盾しない。preview の robots.txt はランナーの配信可否にかかわらずクローラを断る。
