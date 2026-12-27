/** 利用者が持つコレクションの文言 (#1526)。 */

import { defineMessages } from "./messages";

export const userCollectionMessages = defineMessages(
  {
    collections: "Collections",
    listTitle: (login: string) => `Collections | ${login} | p5stage`,
    none: "No collections yet.",
    create: "New collection",
    unlisted: "Unlisted",
    onlyYou: "Only you",
    empty: "No sketches yet.",
    report: "Report this collection",
    hiddenNote:
      "Only you can see this collection: p5stage has hidden it. If this seems wrong, contact us via the Terms page.",
    unlistedNote:
      "Removed from your profile while p5stage reviews it. If this seems wrong, contact us via the Terms page.",
    // 持ち主の操作
    addSketches: "Add sketches",
    edit: "Edit",
    title: "Title",
    description: "Description (optional)",
    onProfile: "Show on my profile",
    order: "Sketches",
    up: "Up",
    down: "Down",
    upName: (title: string) => `Move “${title}” up`,
    downName: (title: string) => `Move “${title}” down`,
    remove: "Remove",
    removeName: (title: string) => `Remove “${title}”`,
    close: "Close",
    cancel: "Cancel",
    add: "Add",
    ownSketches: "My sketches",
    byUrl: "Or a sketch's URL",
    // 消す
    delete: "Delete",
    deleteAsk: "Delete this collection?",
    deleteNote: "This can't be undone. The sketches stay.",
  },
  {
    collections: "コレクション",
    listTitle: (login) => `コレクション | ${login} | p5stage`,
    none: "コレクションはまだありません。",
    create: "新しいコレクション",
    unlisted: "限定公開",
    onlyYou: "自分だけに表示",
    empty: "作品はまだありません。",
    report: "このコレクションを通報",
    hiddenNote:
      "運営が非表示にしていて、自分だけに見えています。心当たりが無いときは、利用規約の窓口からお知らせください。",
    unlistedNote:
      "運営の確認のため、プロフィールから外しています。心当たりが無いときは、利用規約の窓口からお知らせください。",
    addSketches: "作品を足す",
    edit: "編集",
    title: "タイトル",
    description: "説明 (任意)",
    onProfile: "プロフィールに載せる",
    order: "作品",
    up: "上へ",
    down: "下へ",
    upName: (title) => `「${title}」を上へ`,
    downName: (title) => `「${title}」を下へ`,
    remove: "外す",
    removeName: (title) => `「${title}」を外す`,
    close: "閉じる",
    cancel: "キャンセル",
    add: "足す",
    ownSketches: "自分の作品",
    byUrl: "または、作品の URL",
    delete: "削除",
    deleteAsk: "このコレクションを削除しますか",
    deleteNote: "元には戻せません。作品は残ります。",
  }
);
