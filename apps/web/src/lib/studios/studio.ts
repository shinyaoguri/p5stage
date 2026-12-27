/**
 * スタジオ (#207 / #282 / #283 / #291) のデータの形。
 *
 * D1 にも DOM にも触らない。表の定義は `migrations/0028_studios.sql` と
 * `0029_studio_visibility.sql`・`0030_studio_default_license.sql`・
 * `0039_studio_gist_clone.sql` など。
 */

import type { ModerationHold } from "../moderation/report";
import type { CollectionShow } from "./show";

/** スタジオの中での立場。作成者は host として所属する。 */
export const STUDIO_ROLES = ["host", "member"] as const;

export type StudioRole = (typeof STUDIO_ROLES)[number];

/** 作品の置き方。pick = 主催が置いた作品、entry = メンバーが出した作品。 */
export const ENTRY_KINDS = ["pick", "entry"] as const;

export type EntryKind = (typeof ENTRY_KINDS)[number];

/**
 * スタジオページの見える範囲 (ADR 0043 の決定 6・ADR 0116)。
 *
 * - members: 所属者だけ。他の人には 404
 * - unlisted: URL を知る人なら誰でも (ログインしていなくても)
 * - public: unlisted に加えて、スタジオの一覧・トップの棚・検索に載る。誰が見られるかは
 *   unlisted と同じ
 */
export const STUDIO_VISIBILITIES = ["members", "unlisted", "public"] as const;

export type StudioVisibility = (typeof STUDIO_VISIBILITIES)[number];

/**
 * 参加の仕方 (ADR 0043 の決定 7)。
 *
 * - invite: 招待 URL を知る人が参加できる
 * - open: ページを見られるログイン済みの人なら、ページの「参加する」から。
 *   members 以外のときだけ選べる (members のページは所属者にしか見えない — ADR 0116)
 *
 * 招待 URL はどちらでも使える。
 */
export const JOIN_POLICIES = ["invite", "open"] as const;

export type JoinPolicy = (typeof JOIN_POLICIES)[number];

/**
 * スタジオ 1 件。
 *
 * 招待 URL の鍵は持たせない。知っていれば誰でも参加できる値なので、メンバーにも渡る
 * この形に混ぜず、主催にだけ別の経路 (`StudioPage.inviteToken` など) で返す。
 */
export interface Studio {
  readonly id: string;
  readonly ownerId: number;
  readonly title: string;
  readonly description: string;
  /** 受付を閉じた時刻。閉じたスタジオは読めるが作品を受けない。 */
  readonly archivedAt: number | null;
  readonly visibility: StudioVisibility;
  readonly joinPolicy: JoinPolicy;
  /**
   * 名乗る名前の入力例 (ADR 0082 の決定 1)。主催が設定で示す。null は示さない。
   * 見本に出すだけで、形式を強制しない。
   */
  readonly nameHint: string | null;
  /**
   * 主催がメンバーの作品の Gist をまとめて取得できるか (#446 / ADR 0087)。オンの間は参加の
   * 画面と作品を出す欄で告知し、オンの間に出された作品だけが対象になる。
   */
  readonly gistClone: boolean;
  /**
   * 運営の処分 (#529 / ADR 0085 の追記)。null は処分していない。`pending` (通報がたまって
   * 仮に外している) は一覧から外すだけ。`hidden` (運営が制限した) は説明文を伏せ、新しい
   * 参加も止める (`studioDescriptionsShown` / `canJoinOpen`)。
   */
  readonly moderationHold: ModerationHold | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface StudioInput {
  readonly title: string;
  readonly description: string;
}

/** 見える範囲と参加の仕方。2 つは組で決まる (open は members 以外のときだけ)。 */
export interface StudioAccessInput {
  readonly visibility: StudioVisibility;
  readonly joinPolicy: JoinPolicy;
}

export interface StudioMember {
  readonly userId: number;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly role: StudioRole;
  readonly joinedAt: number;
  /**
   * スタジオの中だけで使う名前 (ADR 0082)。本人が名乗っていなければ null。**所属者にだけ**
   * 入れて返し、所属していない閲覧者には null で返す (`memberNamesVisible`)。
   */
  readonly displayName: string | null;
}

/** 主催が名簿から外した人 (#364)。外した主催の設定ページにだけ並べる。 */
export interface RemovedMember {
  readonly userId: number;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly removedAt: number;
}

export interface StudioCollection {
  readonly id: string;
  readonly studioId: string;
  readonly title: string;
  readonly description: string;
  readonly position: number;
  /** 締切。null は締切なし。 */
  readonly deadlineAt: number | null;
  /** 準備中。主催にしか見えない。 */
  readonly draft: boolean;
  /**
   * 出された作品を主催だけが見る (#273 / ADR 0055 の決定 2)。メンバーには自分が出した
   * 作品と主催のピックだけを見せる。主催が「メンバーに見せる」と false になる。
   */
  readonly hostsOnly: boolean;
  /**
   * 雛形の作品 ID (#276 / ADR 0060)。所属者に「この雛形から始める」(派生) を出し、主催は
   * そこからの派生を系譜で辿る。無ければ null。
   */
  readonly templateSketchId: string | null;
  /** 受付の開始 (#530 / ADR 0089)。それまではメンバーが出せない。null は開始の指定なし。 */
  readonly opensAt: number | null;
  /**
   * 締切で受付を止めるか (#530 / ADR 0089)。オンなら締切の後はメンバーが出す・出し直す・
   * 取り下げるのを断る。既定のオフは今の柔らかい締切 (過ぎても出せて、締切後の印が付く)。
   */
  readonly closeAtDeadline: boolean;
  /**
   * 1 人が出せる作品の数の上限 (#531 / ADR 0091)。null は無制限。数えるのはメンバーが出した
   * 作品 (entry) だけで、主催のピックは数えない。出し直しは数えない。
   */
  readonly entryLimit: number | null;
  /**
   * 公開作品だけを受け付けるか (#532 / ADR 0092)。オンならメンバーは限定公開の作品を出せない
   * (出すときに確かめる。出した後に限定公開へ戻しても行は残す)。主催のピックは縛らない。
   */
  readonly publicOnly: boolean;
  /**
   * 作業中を見せ合うか (#859 / ADR 0131 の段階 2)。オンなら、結び付いた作品 (出した作品・
   * 雛形から直に派生した作品) を、作者がエディタで開いている間、作者が「ライブを始める」を
   * 選ばなくてもスタジオの所属者に見せる。作者はその回だけ止められる。
   */
  readonly shareWork: boolean;
  /**
   * 指定したステージの ID (#1432 / ADR 1432)。null は指定なし (見る人の画面で再生する)。
   * ステージが消えても残る。画面に出してよいかは `loadCollectionStage` が決める。
   */
  readonly stageId: string | null;
  /** 順に見せるときの既定の間隔 (秒。#1435)。null は決めていない。 */
  readonly playSeconds: number | null;
  /** 上演の案内 (#1451)。null は出していない。複製では写さない。 */
  readonly show: CollectionShow | null;
  /**
   * 結果を発表した時刻 (#533 / ADR 0093)。null は未発表で、出された作品の印は主催にしか
   * 見えない。発表は受付の終わりや「メンバーに見せる」と別の操作。複製では写さない。
   */
  readonly resultsPublishedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CollectionInput {
  readonly title: string;
  readonly description: string;
  readonly deadlineAt: number | null;
  readonly draft: boolean;
  readonly hostsOnly: boolean;
  /**
   * 雛形の作品 ID (#276 / ADR 0060)。無ければ null。雛形にできるか (`templateRejection`) は
   * 作品を引ける呼び出し側が見る。
   */
  readonly templateSketchId: string | null;
  /** 受付の開始 (#530)。締切より前。 */
  readonly opensAt: number | null;
  /** 締切で受付を止めるか (#530)。オンにできるのは締切があるときだけ。 */
  readonly closeAtDeadline: boolean;
  /** 1 人が出せる作品の数の上限 (#531)。1〜99 か null (無制限)。 */
  readonly entryLimit: number | null;
  /** 公開作品だけを受け付けるか (#532)。 */
  readonly publicOnly: boolean;
  /** 作業中を見せ合うか (#859)。 */
  readonly shareWork: boolean;
  /**
   * 指定するステージの ID (#1432)。null は指定なし。省けば今の指定を保つ (ステージを提供して
   * いない環境のフォームは送らない)。あるかは呼び出し側が `stageAssignable` で見る。
   */
  readonly stageId?: string | null;
  /** 順に見せるときの既定の間隔 (秒。#1435)。5〜3600。null と省略は決めない。 */
  readonly playSeconds?: number | null;
}

/**
 * 主催が出された作品に付ける受賞などの印 (#533 / ADR 0093)。`label` は 1〜20 文字の自由な
 * 文字列 (「最優秀賞」「入選」など)、`rank` は並び順 (1〜99、小さいほど先)。同じ印を
 * 複数の作品に付けてよい。
 */
export interface EntryAward {
  readonly label: string;
  readonly rank: number;
}

export interface StudioEntry {
  readonly collectionId: string;
  readonly sketchId: string;
  readonly addedBy: number;
  readonly addedAt: number;
  /** 出した時点の版 (Gist の SHA)。 */
  readonly addedRevision: string;
  readonly kind: EntryKind;
  /**
   * 出した時点でスタジオが members 以外だったか。非所属者に見せるのは、公開作品と
   * これが true の行だけ (`isEntryVisible`)。出し直すと、そのときの範囲で記録し直す。
   */
  readonly exposed: boolean;
  /**
   * スタジオのページでコードを隠すピックか (#273 / ADR 0055 の決定 3)。隠すのは作品が
   * 限定公開の間だけ (`isCodeHidden`)。
   */
  readonly hideCode: boolean;
}
