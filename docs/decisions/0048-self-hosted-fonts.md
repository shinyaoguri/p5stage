# 0048: 書体を M PLUS U / M PLUS 1 Code にし、自分のオリジンから配る

## 状態

採用 (2026-12-07)

## 文脈

これまでの書体は場面ごとに 3 系統に分かれていた。

- 本文: `system-ui` を先頭にした端末任せ。Mac ではヒラギノ + San Francisco、Windows では
  Segoe UI + Yu Gothic UI になる
- エディタ画面: JetBrains Mono (#94 で canvastage に寄せたもの。npm 同梱の woff2 を配る)
- ページに直接置くコード片 (トップ・404・規約など): `ui-monospace` の直書き

端末で見た目が変わり、和文と欧文の調子もそろわない。

「第三者ドメインへ読みに行かない」という方針は #94 のときに `settings/definitions.ts` の
コメントにだけ書かれ、ADR にはなっていなかった。今回 Google Fonts を使う案も出たので、
配り方もあわせて決める。

## 決定

1. **既定の書体は M PLUS U** (`--body-font-family`、BaseLayout.astro)。読み込めなかったときは
   端末の書体へフォールバックする
2. **コードの書体は M PLUS 1 Code**。次の 3 か所すべてに当てる
   - エディタの中身 (`--editor-font-family`。設定の「書体」で変えられる既定)
   - エディタの操作系 (`--ui-font-family`。等幅のまま固定し、幅が動かないようにする)
   - ページに直接置くコード片 (`--code-font-family`)
3. **どちらも `@fontsource-variable/*` の woff2 を、自分のオリジン (`/_astro/*`) から配る**。
   Google Fonts など第三者のドメインへは読みに行かない
4. JetBrains Mono の依存は外す。設定に前の既定がそのまま残っている人は、新しい既定へ引き継ぐ
   (`settings.ts` の `LEGACY_FONT_FAMILIES`)
5. 実行 iframe (apps/preview) の書体には触らない。作品の見た目は作者のコードが決める

## 理由 (自前配信)

- **キャッシュの共有という利点はもう無い。** 主要ブラウザは 2020 年ごろから HTTP
  キャッシュをサイトごとに分けている。「他のサイトで Google Fonts をダウンロード済みなら速い」は
  成り立たない
- **和文の分割は同等。** fontsource は Google Fonts と同じ約 120 の `unicode-range` 分割を
  持つ。ブラウザがダウンロードするのは表示する文字の分だけ
- **接続が増えない。** Google Fonts では `fonts.googleapis.com` と `fonts.gstatic.com` へ
  接続が要る。自前なら HTML と同じオリジンで済む
- **外部送信が増えない。** Google Fonts を読むと、閲覧者の IP アドレスと Referer が Google に
  届く。電気通信事業法の外部送信規律を考えると、プライバシーポリシー (要件 Phase 6) に
  送信先として書くことになる。自前ならその項目自体が生じない

## 却下した案

- **Google Fonts から読む。** `<link>` 1 行で済み、書体の追加・差し替えも楽になる。
  しかし上の理由で表示の速さに勝る点が無く、外部送信が 1 つ増える
- **端末の書体に任せる (従来の本文)。** 何も配らずに済むが、端末で見た目が変わる問題が残る

## 影響

- 配信物に woff2 が約 240 個増える (2 書体 × 約 120 分割)。Workers の静的アセットの
  ファイル数上限には十分な余裕がある
- 書体を足すときは、fontsource のパッケージを入れて CSS を import する。足した書体を
  設定の選択肢に並べるなら、その書体も同じく自前で配る
