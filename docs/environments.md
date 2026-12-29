# 3 つの環境の使い分け

p5stage は、動かす版の違う 3 つの環境に分かれている。ここは使う人と試す人のための案内。配信・昇格・障害対応の
手順は [operations.md](operations.md)、分けた理由は [ADR 1145](decisions/1145-environment-promotion.md) と
[ADR 1214](decisions/1214-beta-shares-production-data.md) にある。

| | 本番 | Beta | Dev |
|---|---|---|---|
| 本体 | https://p5stage.org | https://beta.p5stage.org | https://dev.p5stage.org |
| Cast | https://cast.p5stage.org | https://cast-beta.p5stage.org | https://cast-dev.p5stage.org |
| 使える人 | 誰でも | 開放した後は誰でも (招待や申請は無い)。**今は指定した開発者だけ** | 指定した開発者だけ |
| 動く版 | Beta で確かめ、運営者が昇格した版 | Dev で確かめ、運営者が配った版 | main に入った最新の版 |
| 作品の保存先 | 作者の GitHub Gist と p5stage | **本番と同じ** | Dev 専用の別の Gist と保存先 |

どの環境でも、制作と保存には GitHub でのログインと利用規約への同意 (公開した後) が要る。本番と、開放した後の Beta では、
公開作品をログインせずに見られる。

## 出ている版を確かめる

本体の URL に `/api/revision` を付けて開くと、出ている版のコミット (`sha`) が見える。例:
https://p5stage.org/api/revision 。本番の版の内容は
[Releases](https://github.com/shinyaoguri/p5stage/releases) にある。

## Beta を使う前に

- **本番と同じ作品を編集する。** Beta で保存した変更は、本番の作品にもそのまま入る。公開範囲を変えれば本番でも変わる
- 新しい版を先に試す場所なので、不具合が作品に影響することがある。気になるときは、先に作品を
  [手元に保存](#作品を手元に保存する)しておく
- ライブ・スタジオ・ステージ・Cast・個人のコレクション・フォローとお知らせは、今は Beta だけで使える。Beta で
  公開した作品は、本番の一覧と作品ページにもそのまま出る
- 作品の削除など、元に戻せない操作は Beta ではできない。本番で行う。Beta にしか無いもの (スタジオなど) は Beta で消せる
- ログインは環境ごとに行う。ブラウザに残った未保存の下書きも、環境の間で移らない
- Beta を閉じることがある。保存した作品は本番でそのまま続けられる。未保存の下書きは、閉じた後も
  https://beta.p5stage.org/edit から手元に保存できる

## Dev を使う前に

- 作品は Dev 専用の別の Gist に保存される。**本番や Beta には移らず、Dev の URL も本番では開けない**
- 開発中の機能とデータの形をそのまま試すので、作品がいつまで残るかは約束しない。残したいものは手元に保存する

## GitHub の権限について

ログインで求める `gist` の権限は、GitHub の仕組み上、**あなたのすべての Gist を読み書きできる。** p5stage が操作するのは、
その環境の作品として登録した Gist だけだが、不具合やトークンの流出があれば、ほかの Gist にも影響しうる。
[GitHub の設定](https://github.com/settings/applications)からいつでも取り消せる。

## 作品を手元に保存する

作者は、エディタの「情報」にある「ZIP でダウンロード」から、保存済みの最新版のコードと素材を取り出せる
([ADR 1170](decisions/1170-sketch-zip-download.md))。未保存の変更は入らない。コードは作者の Gist にも残る。
素材 (画像・音・3D モデル) は Gist に入らないので、手元に要るなら ZIP を使う。

## 意見と不具合の報告

[GitHub Issues](https://github.com/shinyaoguri/p5stage/issues) に、使った環境と `/api/revision` の `sha` を添えて書く。
**Issue は誰でも読める。** 名前・メールアドレス・限定公開の作品の URL など、公開したくないことは書かない。
そうした連絡を受ける窓口は、プライバシーポリシーと一緒に公開する (#1337)。脆弱性は [SECURITY.md](../SECURITY.md) の手順で知らせる。
