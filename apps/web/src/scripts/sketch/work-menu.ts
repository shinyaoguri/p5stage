/**
 * スケッチのメニュー (#87 の段階 3 / #307)。
 *
 * 右上の操作列に並んでいたもののうち、**スケッチを扱う操作**をここへ集約する —
 * 新規・開く (#307)、今の作品のタグ・アセット・公開範囲、作品ページ・Gist。
 * 集約先を「アカウント」と「スケッチ」に分けたのは、どちらの持ち物かで押す場所が
 * 決まる方が覚えやすいため (アカウントメニューに全部入れると、作品の操作を
 * 「自分」の下から探すことになる)。
 *
 * **新規・開くもこちら** (#307 で #87 の段階 2 を改めた)。当初は「今開いている作品に
 * 属さない」ことを理由にアカウントメニューへ置いたが、利用者はそれをファイルメニューの
 * 「新規・開く」として探し、アカウントの下は探さない。アカウントメニューに残すのは
 * 「誰か・自分の見え方 (設定)・セッション」だけ。
 *
 * 置き場所は**画面上部中央の、作品の名前の右**。同じ作品を指す 3 つ (実行・名前・
 * このメニュー) が横に並ぶので、視線が名前から離れない。押すボタン (保存・全画面・
 * アカウント) が右上に揃っているのに対し、こちらは**今開いている作品**を指す側の集まり。
 *
 * 中身を作るのは各パネル。ここは器と並び順だけを持つ (アカウントメニューと同じ分担)。
 */

import "../../styles/work-menu.css";

import { DropdownMenu, makeMenuSeparator } from "../ui/menu";
import { makeToolbarButton } from "../ui/toolbar-button";

export class WorkMenu {
  readonly #menu: DropdownMenu;

  constructor(host: HTMLElement) {
    const toggle = makeToolbarButton({
      id: "work-menu-toggle",
      icon: "chevronDown",
      // 実際の名前は開閉に合わせて `labelFor` が入れ直す。
      label: "スケッチのメニューを開く",
    });
    toggle.classList.add("work-menu-toggle");

    this.#menu = new DropdownMenu(host, toggle, {
      id: "work-menu",
      // 「この作品」ではなく「スケッチ」。新規・開くも入るので、今の作品に限らない
      // 名前にする (#307)。「ファイル」はエディタのファイルタブ (sketch.js など) と紛れる。
      label: "スケッチ",
      labelFor: (open) =>
        open ? "スケッチのメニューを閉じる" : "スケッチのメニューを開く",
    });
  }

  /** 項目を足す。並ぶ順は足した順。 */
  addItem(item: HTMLElement): void {
    this.#menu.body.appendChild(item);
  }

  /** 意味の違う群の間に区切りを入れる。 */
  addSeparator(): void {
    this.#menu.body.appendChild(makeMenuSeparator());
  }
}
