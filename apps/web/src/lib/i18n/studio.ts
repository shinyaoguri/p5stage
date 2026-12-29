/** スタジオの一覧・ページ・参加・設定の文言 (#1313)。コレクションは `collection.ts`。 */

import type { HostAction } from "../studios/access";
import type { StudioVisibility } from "../studios/studio";
import { defineMessages } from "./messages";

const people = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

export const studioMessages = defineMessages(
  {
    studios: "Studios",
    copy: "Copy",
    host: "Host",
    members: "Members",
    creator: "Creator",
    title: "Title",
    description: "Description (optional)",
    notOfficial: "This studio is run by a p5stage user, not by p5stage.",
    // 一覧
    listDescription:
      "Public studios on p5stage. Ones closing soonest come first.",
    listLead: "Anyone can view these studios. Ones closing soonest come first.",
    noPublicStudios: "No public studios yet.",
    findPublic: "Find public studios",
    forStage: (name: string) =>
      `Choose or create a studio to call for sketches for “${name}”.`,
    forOwnStage: "While the studio is public, the call appears on the stage.",
    forOthersStage:
      "You don't own the stage, so the call won't appear on its page.",
    loginToSee: "Log in to see the studios you've joined.",
    hosting: "Studios you host",
    joined: "Studios you've joined",
    none: "None yet.",
    closed: "Closed",
    create: "Create a studio",
    createButton: "Create",
    titleExample: "e.g. Intro to creative coding",
    descriptionExample: "e.g. Spring 2027 class / Workshop on Dec 14",
    cannotCreate: "You can't create studios here.",
    // ページ
    about: "About this studio",
    youHost: "You're a host",
    youMember: "You're a member",
    membersOnly: "Members only",
    unlisted: "Anyone with the URL",
    public: "Public",
    closedStudio: "Closed to submissions",
    open: "Open",
    inviteUrl: "Invite URL",
    copyInvite: "Copy invite URL",
    settings: "Settings",
    writingNow: "Working now",
    collections: "Collections",
    noCollections: "No collections yet.",
    noCollectionsHost: "No collections yet. Add one for each theme or session.",
    addCollection: "Add a collection",
    submissions: "Submissions",
    membersHidden: "Only hosts and members can see member names.",
    noPeople: "None yet.",
    morePeople: (count: number) => `${count} more`,
    yourName: "Your name",
    memberName: "Name in this studio (optional)",
    memberNameExample: "e.g. Student ID and name",
    memberNameNote: (login: string) =>
      `Only hosts and members see it, as “name @${login}”.`,
    unnamed: "No name set",
    report: "Report this studio",
    restricted:
      "This studio is restricted by p5stage. Its descriptions are hidden and no one can join. Sketches and members stay. Contact us through the Terms page if you think this is a mistake.",
    listingHeld:
      "This studio is hidden from the studio list while p5stage reviews it. Everything else still works. Contact us through the Terms page if you think this is a mistake.",
    // 参加
    join: "Join",
    loginAndJoin: "Log in and join",
    joinTitle: (title: string) => `Join ${title}`,
    invitation: "You're invited to a studio",
    hostedBy: (login: string) => `Host: ${login}`,
    removed:
      "A host removed you from this studio, so you can't rejoin. Contact a host to return.",
    joinStopped: "This studio isn't accepting new members now.",
    joinClosed: "This studio is closed, so you can't join.",
    joinByInvite: "You need an invite URL from a host to join.",
    joinLogin:
      "Log in with GitHub to join. Your sketches are saved to your own Gists.",
    joinAs: (login: string) =>
      `You'll join as ${login}. Hosts and members see your GitHub username.`,
    joinOpenNote:
      "Anyone can join and submit sketches. Hosts and members see your GitHub username.",
    joinOpenLogin: "Anyone can join. Log in with GitHub to continue.",
    // 設定
    settingsTitle: "Studio settings",
    cannotHost:
      "You can't edit this studio or invite people here. You can still remove members, narrow who can view, close, and delete it.",
    inviteNote: "Anyone who opens this URL can log in with GitHub and join.",
    regenerate: "Replace",
    hostsNote: "Only the creator can add or remove hosts.",
    cohostNote: "To remove a co-host, first make them a member.",
    noMembers: "No members yet.",
    remove: "Remove",
    removedPeople: "Removed people",
    restore: "Restore",
    promote: "Make host",
    removeHost: "Remove as host",
    stepDown: "Step down as host",
    access: "Who can view and join",
    visibility: "Who can view",
    membersOnlyChoice: "Hosts and members",
    membersOnlyNote: "No one else can tell it exists.",
    unlistedChoice: "Anyone with the URL",
    unlistedNote: "No login needed. Not in lists or search.",
    publicNote: "No login needed. Shown in lists, the home page, and search.",
    wideningNote:
      "If you widen this, others can see sketches submitted from then on. Unlisted sketches already submitted and member names stay hidden.",
    joinPolicy: "Who can join",
    joinInvite: "Anyone with the invite URL",
    joinInviteNote: "Only people who open the invite URL can join.",
    joinOpen: "Anyone",
    joinOpenChoiceNote:
      "People join from the studio page. Not available when only hosts and members can view.",
    narrowNote:
      "Others will no longer see the studio, and joining will need an invite URL. You can't widen it again here.",
    narrow: "Limit to hosts and members",
    gistClone: "Download all Gists",
    gistCloneNote:
      "Hosts can download the Gists of sketches submitted while this is on, with every saved revision. Members are told.",
    gistCloneCounts: (included: number, excluded: number, pending: number) =>
      [
        `${people(included, "sketch is", "sketches are")} included.`,
        excluded > 0
          ? `${excluded} submitted while this was off ${excluded === 1 ? "isn't" : "aren't"}.`
          : "",
        pending > 0
          ? `${people(pending, "submitted revision hasn't", "submitted revisions haven't")} reached the Gist yet.`
          : "",
      ]
        .join(" ")
        .trim(),
    gistCloneOff: "Off now.",
    gistCloneRun: "Put the script in an empty folder and run it (needs git):",
    gistCloneScript: "Get the script",
    gistCloneStop: "Turn off",
    gistCloneAllow: "Allow downloads",
    editInfo: "Edit studio details",
    descriptionRestricted:
      "Descriptions are hidden while p5stage restricts this studio.",
    nameHint: "Name example (optional)",
    nameHintNote: "Shown as a sample where members enter their name.",
    order: "Collection order",
    orderEmpty: "Add two or more collections to reorder them here.",
    orderNote: "The studio page shows them in this order.",
    up: "Up",
    down: "Down",
    upName: (title: string) => `Move “${title}” up`,
    downName: (title: string) => `Move “${title}” down`,
    saveOrder: "Save order",
    reception: "Submissions",
    receptionClosed: "Closed. No one can submit, withdraw, or join.",
    receptionOpen: "While closed, no one can submit, withdraw, or join.",
    cannotReopen: "You can't reopen it here.",
    reopen: "Reopen",
    close: "Close submissions",
    duplicate: "Copy for the next session",
    duplicateNote: (count: number) =>
      `Copies ${people(count, "collection", "collections")}, the hosts' picks, and who can view and join. Members, their sketches, and the invite URL aren't copied.`,
    duplicateShift: (weeks: number) =>
      `Opening times and deadlines move ${people(weeks, "week", "weeks")} later. You can change them.`,
    duplicateSame:
      "Opening times and deadlines stay the same. You can change them.",
    duplicateButton: "Create a copy",
    delete: "Delete studio",
    deleteNote: "This can't be undone. Sketches stay with their authors.",
    deleteButton: "Delete this studio",
    // 確認と知らせ
    closeAsk: "Close submissions?",
    closeEffect: "No one can submit, withdraw, or join",
    closeKeeps: "People can still view the page, and hosts can still edit",
    closeReads: "People can still view the page",
    closeUndo: "You can reopen it anytime",
    gistCloneAsk: "Let hosts download all Gists?",
    gistCloneEffect:
      "All hosts can download the Gists of sketches submitted from now on, with every saved revision",
    gistCloneTold: "Members are told when they join and submit",
    gistClonePast:
      "Sketches submitted while this was off aren't included until their authors submit them again",
    gistCloneUndo: "You can turn it off anytime",
    widenAsk: "Let anyone with the URL view this studio?",
    widenPublicAsk: "Make this studio public?",
    listAsk: "Make this studio public and list it?",
    widen: "Widen",
    widenEffect:
      "Anyone with the URL can see sketches submitted from now on, without logging in",
    widenPast:
      "Unlisted sketches already submitted stay hidden until their authors submit them again",
    widenCounts:
      "Others see public sketches and the number of hosts and members",
    listEffect: "It appears in the studio list, the home page, and search",
    listSame: "Which sketches others can see doesn't change",
    regenerateAsk: "Replace the invite URL?",
    regenerateEffect: "The current URL stops working right away",
    regenerateKeeps: "Current members stay",
    regenerated: "Replaced. The old URL no longer works",
    inviteCopied: "Copied the invite URL",
    copySelected: "Copy the selected URL",
    promoteAsk: (login: string) => `Make ${login} a host?`,
    promoteNote:
      "They can edit collections, manage sketches, and replace the invite URL.",
    removeHostAsk: (login: string) => `Remove ${login} as host?`,
    removeHostNote: "They stay as a member, and their sketches stay.",
    stepDownAsk: "Step down as host?",
    stepDownNote:
      "You stay as a member, and your sketches stay. Only the creator can make you a host again.",
    removeAsk: (login: string) => `Remove ${login} from the studio?`,
    removeEffect: "They can no longer submit sketches",
    removeUndo:
      "They can't rejoin with the invite URL. Restore them from “Removed people” here",
    removeKeeps: "Their submitted sketches stay. Remove those one by one",
    deleteAsk: (title: string) => `Delete “${title}”?`,
    deleteEffect:
      "The studio page, collections, and invite URL disappear for everyone",
    deleteKeeps: "Sketches stay on their own pages",
    deleteNoUndo: "You can't undo this",
    deleteConfirm: "Delete",
  },
  {
    studios: "スタジオ",
    copy: "コピー",
    host: "主催",
    members: "メンバー",
    creator: "作成者",
    title: "タイトル",
    description: "説明 (任意)",
    notOfficial:
      "このスタジオは利用者が開いたもので、p5stage が主催するものではありません。",
    listDescription:
      "p5stage で開かれている公開のスタジオ。受付中の回の締切が近い順に並びます。",
    listLead:
      "誰でも見られるスタジオです。受付中の回の締切が近い順に並びます。",
    noPublicStudios: "公開のスタジオはまだありません。",
    findPublic: "公開のスタジオを探す",
    forStage: (name) =>
      `「${name}」で募集するスタジオを選ぶか、新しく作ってください。`,
    forOwnStage: "公開のスタジオなら、募集がステージのページに出ます。",
    forOthersStage:
      "ほかの人のステージなので、募集はステージのページには出ません。",
    loginToSee: "ログインすると、参加しているスタジオがここに並びます。",
    hosting: "主催しているスタジオ",
    joined: "参加しているスタジオ",
    none: "まだありません。",
    closed: "受付終了",
    create: "スタジオを作る",
    createButton: "作る",
    titleExample: "例: クリエイティブコーディング入門",
    descriptionExample: "例: 2027 前期の授業 / 12/14 開催のワークショップ",
    cannotCreate: "この環境では、新しいスタジオを作れません。",
    about: "このスタジオについて",
    youHost: "あなたは主催です",
    youMember: "あなたはメンバーです",
    membersOnly: "主催とメンバーだけが見られます",
    unlisted: "URL を知る人が見られます",
    public: "公開",
    closedStudio: "受付を閉じたスタジオ",
    open: "受付中",
    inviteUrl: "招待 URL",
    copyInvite: "招待 URL をコピー",
    settings: "設定",
    writingNow: "いま書いています",
    collections: "コレクション",
    noCollections: "コレクションはまだありません。",
    noCollectionsHost:
      "コレクションはまだありません。お題や回ごとに作ってください。",
    addCollection: "コレクションを足す",
    submissions: "提出状況",
    membersHidden: "メンバーの名前は、主催とメンバーにだけ見えます。",
    noPeople: "まだいません。",
    morePeople: (count) => `ほか ${count} 人`,
    yourName: "あなたの名前",
    memberName: "このスタジオの中だけで使う名前 (任意)",
    memberNameExample: "例: 学籍番号 氏名",
    memberNameNote: (login) =>
      `主催とメンバーにだけ「名前 @${login}」と見えます。`,
    unnamed: "名乗っていません",
    report: "このスタジオを通報",
    restricted:
      "このスタジオは運営により制限中です。説明文を出さず、新しい参加を受け付けません。作品と所属はそのままです。心当たりが無いときは、利用規約の窓口からお知らせください。",
    listingHeld:
      "運営の確認のため、一覧から外しています。ほかはそのまま使えます。心当たりが無いときは、利用規約の窓口からお知らせください。",
    join: "参加する",
    loginAndJoin: "ログインして参加する",
    joinTitle: (title) => `${title} に参加`,
    invitation: "スタジオへの招待",
    hostedBy: (login) => `主催: ${login}`,
    removed:
      "主催に外されているため、参加し直せません。戻るには主催に連絡してください。",
    joinStopped: "このスタジオは現在、新しい参加を受け付けていません。",
    joinClosed: "このスタジオは受付を閉じているため、参加できません。",
    joinByInvite: "参加するには、主催が配る招待 URL が要ります。",
    joinLogin:
      "GitHub でログインして参加します。作品はあなた自身の Gist に保存されます。",
    joinAs: (login) =>
      `${login} として参加します。主催とメンバーに GitHub のユーザー名が見えます。`,
    joinOpenNote:
      "誰でも参加して作品を出せます。主催とメンバーに GitHub のユーザー名が見えます。",
    joinOpenLogin: "誰でも参加できます。GitHub でログインしてください。",
    settingsTitle: "スタジオの設定",
    cannotHost:
      "この環境では、内容の変更と新しい招待はできません。メンバーを外す・範囲を狭める・受付を閉じる・削除するは使えます。",
    inviteNote: "この URL を開いた人は、GitHub でログインして参加できます。",
    regenerate: "作り直す",
    hostsNote: "主催を増やしたり外したりできるのは、作成者だけです。",
    cohostNote: "共同主催を外すときは、先に主催から外します。",
    noMembers: "まだメンバーはいません。",
    remove: "外す",
    removedPeople: "外した人",
    restore: "戻す",
    promote: "主催にする",
    removeHost: "主催から外す",
    stepDown: "主催を降りる",
    access: "見える範囲と参加の仕方",
    visibility: "見える範囲",
    membersOnlyChoice: "主催とメンバーだけ",
    membersOnlyNote: "ほかの人には、あることも分かりません。",
    unlistedChoice: "URL を知る人",
    unlistedNote: "ログインなしで見られます。一覧や検索には載りません。",
    publicNote: "ログインなしで見られ、一覧・トップ・検索に載ります。",
    wideningNote:
      "広げると、これから出される作品が外からも見えます。すでに出ている限定公開の作品とメンバーの名前は、見えないままです。",
    joinPolicy: "参加の仕方",
    joinInvite: "招待 URL を知る人",
    joinInviteNote: "招待 URL を開いた人だけが参加できます。",
    joinOpen: "誰でも",
    joinOpenChoiceNote:
      "スタジオのページから参加できます。見える範囲が「主催とメンバーだけ」のときは選べません。",
    narrowNote:
      "他の人には見えなくなり、参加には招待 URL が要るようになります。この環境では広げ直せません。",
    narrow: "主催とメンバーだけに戻す",
    gistClone: "作品の Gist をまとめて取得",
    gistCloneNote:
      "許している間に出された作品の Gist を、主催の全員が、保存した全部の版ごと取得できます。メンバーにも知らせます。",
    gistCloneCounts: (included, excluded, pending) =>
      [
        `今の対象は ${included} 件です。`,
        excluded > 0
          ? `許していない間に出された ${excluded} 件は含みません。`
          : "",
        pending > 0
          ? `${pending} 件は、出された版がまだ Gist に届いていません。`
          : "",
      ].join(""),
    gistCloneOff: "今は許していません。",
    gistCloneRun:
      "スクリプトを空のフォルダに置いて実行します (git が要ります):",
    gistCloneScript: "スクリプトを取得",
    gistCloneStop: "取得を止める",
    gistCloneAllow: "取得を許す",
    editInfo: "スタジオの情報を編集",
    descriptionRestricted: "運営により制限中のため、説明文は出ていません。",
    nameHint: "名前の入力例 (任意)",
    nameHintNote: "メンバーが名前を名乗る欄に、見本として出します。",
    order: "コレクションの並び",
    orderEmpty: "コレクションが 2 つ以上になると、ここで並べ替えられます。",
    orderNote: "スタジオのページに、この順で並びます。",
    up: "上へ",
    down: "下へ",
    upName: (title) => `「${title}」を上へ`,
    downName: (title) => `「${title}」を下へ`,
    saveOrder: "並びを保存",
    reception: "受付",
    receptionClosed: "閉じています。作品の出し入れと新しい参加はできません。",
    receptionOpen: "閉じている間は、作品の出し入れと新しい参加を止めます。",
    cannotReopen: "この環境では開け直せません。",
    reopen: "受付を開け直す",
    close: "受付を閉じる",
    duplicate: "次の回のために複製",
    duplicateNote: (count) =>
      `コレクション (${count} 個) と主催のピック、見える範囲・参加の仕方を引き継ぎます。メンバーとその作品・招待 URL は引き継ぎません。`,
    duplicateShift: (weeks) =>
      `締切と受付の開始は ${weeks} 週あとにずらします。後から直せます。`,
    duplicateSame: "締切と受付の開始はそのまま引き継ぎます。後から直せます。",
    duplicateButton: "複製して作る",
    delete: "スタジオを削除",
    deleteNote: "元に戻せません。出された作品は、作者のもとに残ります。",
    deleteButton: "このスタジオを削除",
    closeAsk: "受付を閉じますか",
    closeEffect: "作品を出す・取り下げる・新しく参加する、ができなくなります",
    closeKeeps: "ページは読め、主催は編集を続けられます",
    closeReads: "ページはこれまでどおり読めます",
    closeUndo: "いつでも開け直せます",
    gistCloneAsk: "作品の Gist をまとめて取得できるようにしますか",
    gistCloneEffect:
      "主催の全員が、これから出される作品の Gist を、保存した全部の版ごと取得できます",
    gistCloneTold: "メンバーには、参加するときと作品を出すときに知らせます",
    gistClonePast:
      "許していない間に出された作品は、作者が出し直すまで対象になりません",
    gistCloneUndo: "いつでも止められます",
    widenAsk: "見える範囲を「URL を知る人」に広げますか",
    widenPublicAsk: "見える範囲を「公開」に広げますか",
    listAsk: "スタジオを「公開」にして一覧に載せますか",
    widen: "広げる",
    widenEffect:
      "これから出される作品は、URL を知る人なら誰でもログインなしで見られます",
    widenPast:
      "すでに出ている限定公開の作品は、作者が出し直すまで外からは見えないままです",
    widenCounts: "公開の作品と、主催・メンバーの人数は外から見えます",
    listEffect: "スタジオの一覧・トップ・検索に載ります",
    listSame: "外から見える作品は変わりません",
    regenerateAsk: "招待 URL を作り直しますか",
    regenerateEffect: "今の URL はすぐに使えなくなります",
    regenerateKeeps: "参加済みのメンバーはそのまま残ります",
    regenerated: "招待 URL を作り直しました。前の URL はもう使えません",
    inviteCopied: "招待 URL をコピーしました",
    copySelected: "選んだ URL をコピーしてください",
    promoteAsk: (login) => `${login} さんを主催にしますか`,
    promoteNote:
      "コレクションの編集や作品の整理、招待 URL の作り直しができるようになります。",
    removeHostAsk: (login) => `${login} さんを主催から外しますか`,
    removeHostNote: "メンバーに戻り、出した作品はそのままです。",
    stepDownAsk: "主催を降りますか",
    stepDownNote:
      "メンバーに戻り、出した作品はそのままです。主催に戻せるのは作成者だけです。",
    removeAsk: (login) => `${login} さんをスタジオから外しますか`,
    removeEffect: "作品を出せなくなります",
    removeUndo:
      "招待 URL からは参加し直せません。戻すときは、この設定の「外した人」から戻します",
    removeKeeps:
      "これまでに出した作品は残ります。下げるときは作品ごとに外してください",
    deleteAsk: (title) => `「${title}」を削除しますか`,
    deleteEffect:
      "ページ・コレクション・招待 URL は、主催にもメンバーにも見えなくなります",
    deleteKeeps: "出された作品は、作品ページや作者の一覧に残ります",
    deleteNoUndo: "元に戻せません",
    deleteConfirm: "削除する",
  }
);

type StudioMessages = ReturnType<typeof studioMessages>;

/** 主催の立場を変えるボタン。確かめのダイアログの押すボタンも同じ言葉にする。 */
export function hostActionLabel(t: StudioMessages, action: HostAction): string {
  return {
    promote: t.promote,
    remove: t.removeHost,
    stepDown: t.stepDown,
  }[action];
}

/** 見える範囲の札 (ADR 0116)。 */
export function visibilityChip(
  t: StudioMessages,
  visibility: StudioVisibility
): string {
  return {
    members: t.membersOnly,
    unlisted: t.unlisted,
    public: t.public,
  }[visibility];
}
