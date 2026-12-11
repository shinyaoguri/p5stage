/**
 * エディタの「ファイル」のメニュー (#713 / ADR 0110 決定 4)。
 *
 * 置くのは**書き始め方だけ** — 新しいスケッチ・Gist から開く。以前はこの位置に「スケッチの
 * メニュー」(#87 の段階 3 / #307) があり、今の作品の操作も一緒に並んでいた。今の作品を知る・
 * 直す操作は帯の「情報」、人に見せる操作は「共有」、アセットはファイルのタブの横へ移った。
 *
 * 置き場所は作品の名前の右。中身を作るのは各パネルで、ここは器と並び順だけを持つ。
 */

import { DropdownMenu, makeMenuHeading } from "../ui/menu";
import { makeToolbarButton } from "../ui/toolbar-button";

const LABEL = "ファイル";

export class FileMenu {
  readonly #menu: DropdownMenu;

  constructor(host: HTMLElement) {
    const toggle = makeToolbarButton({
      id: "file-menu-toggle",
      icon: "folder",
      label: LABEL,
    });
    this.#menu = new DropdownMenu(host, toggle, {
      id: "file-menu",
      label: LABEL,
    });
    this.#menu.body.appendChild(makeMenuHeading(LABEL));
  }

  /** 項目を足す。並ぶ順は足した順。 */
  addItem(item: HTMLElement): void {
    this.#menu.body.appendChild(item);
  }
}
