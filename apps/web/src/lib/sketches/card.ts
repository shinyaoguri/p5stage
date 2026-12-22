/**
 * 一覧に並べるカードの組み立て (Phase 5)。
 *
 * D1 にも DOM にも触らない純ロジック。フィードやトップの棚と作者のページが同じカードを
 * 出すので、**どの作品にどのサムネイルを当てるか**の判断をここ 1 つに置く。
 */

import {
  formatThumbnailLayout,
  motionPath,
  thumbnailPath,
} from "@p5stage/shared";

import { isStudioLive, showsLiveMark } from "../live/presence";

import { sketchPath } from "./content";
import { LIVE_HIDDEN, viewerFaceOf, withoutLive } from "./edit-visibility";
import { faceOf, latestAsFace, type SketchWithOwner } from "./sketch";

/** カード 1 枚に要る値。ここから先は見た目の話 (SketchGrid.astro)。 */
export interface SketchCard {
  /** 作品 ID。開いたままの一覧が終わったライブの印を外すときの目印 (#428)。 */
  readonly id: string;
  /**
   * 作品ページへのリンク。null ならリンクを張らずに描く (コードを隠したスタジオの
   * ピック — #273 / ADR 0055)。
   */
  readonly href: string | null;
  readonly title: string;
  readonly ownerLogin: string;
  readonly ownerAvatarUrl: string | null;
  readonly updatedAt: number;
  /** サムネイルが引けないときは null (カード側はプレースホルダを出す)。 */
  readonly thumbnailUrl: string | null;
  /**
   * 動くサムネイル (#268 / ADR 0042) の URL。撮れていなければ null。
   *
   * カードは静止画を poster にして、この動画を音無しで繰り返す。動画のあるカードは
   * 既に動いているので、ホバー再生 (`playback`) はしない。
   */
  readonly motionUrl: string | null;
  /**
   * ライブ中か (#205 / ADR 0037)。作者がいまエディタで開いている作品。
   *
   * 一覧は共有キャッシュ (`s-maxage=60`) から配るので、「ライブ」の表示の出入りは
   * 最大 60 秒遅れる (失効の遅れ 90〜150 秒と同じ桁として受け入れる — ADR 0037 の決定 5)。
   * 開いたままのページでは、一覧のスクリプトが終わったライブの印を後から外す
   * (`scripts/ui/live-marks.ts` — #428)。
   */
  readonly live: boolean;
  /**
   * ライブの印が、スタジオの所属者にだけ見せるライブ (#858 / ADR 0131) のものか。
   * 「いま書いています」の棚 (`toStudioLiveCards`) にだけ立つ。
   *
   * この印は開いたままの一覧に外させない (`data-live-sketch-id` を付けない — SketchGrid.astro)。
   * 外す根拠の `/api/sketches/live` は公開のライブしか載せず、所属者にだけ見せるライブを
   * 「終わった」と取り違えるため (#921)。コレクションのページの「作業中」の札と同じ扱いで、
   * 書き終えた後も読み直すまでは印が残る (棚は `private, no-store` で、読み直せば消える)。
   */
  readonly studioLive: boolean;
  /**
   * 元の Gist が GitHub 側で消えた (凍結した — ADR 0026) 作品か。
   *
   * 凍結した作品を並べるのはいいねした作品の一覧だけ (#224)。サムネイルと再生は
   * そのまま出し (作品ページも最後の版と過去の版を見せる)、凍結の目印だけを付ける。
   */
  readonly frozen: boolean;
  /**
   * マウスを乗せたときに動かす中身 (UI 刷新 U-3 / ADR 0040)。動かせなければ null。
   *
   * 取りに行くのは版の中身のエンドポイント (`/api/sketches/:id/revisions/:rev`)。
   * 公開作品の中身は不変で `immutable` に配られるので、同じカードに何度乗せても
   * 取り直さない。
   */
  readonly playback: CardPlayback | null;
}

/** カードで動かす中身の在りか。 */
export interface CardPlayback {
  readonly sketchId: string;
  /** 配信中の版。動かすのはいま作品ページで出るのと同じもの。 */
  readonly revision: string;
  /**
   * サムネイルを撮ったときの見え方 (`formatThumbnailLayout` の形)。測れていなければ
   * null で、そのときはカードの大きさのまま動かす。
   */
  readonly layout: string | null;
}

/**
 * カードで動かせるか。動かせるなら在りかを返す。
 *
 * **公開作品だけ**。版の中身のエンドポイントは公開作品にだけ共有キャッシュを許す
 * ので、一覧でマウスを動かすたびに Worker まで来る形にしない。一覧は公開作品しか並べないが、
 * 本人にだけ見せる一覧 (いいねした作品) に限定公開が混ざっても動かさない。
 */
function playbackOf(sketch: SketchWithOwner): CardPlayback | null {
  if (sketch.visibility !== "public") return null;
  return playbackIgnoringVisibility(sketch);
}

/**
 * 公開範囲を問わずに、動かす中身の在りかを決める。
 *
 * 動かすのは作品の顔 (最後に編集の回の区切りが付いた版 — #679 / ADR 0108)。カードは
 * 作者以外にも並ぶので、編集の回の途中の版を出さない。
 */
function playbackIgnoringVisibility(
  sketch: SketchWithOwner
): CardPlayback | null {
  return playbackOfFace(viewerFaceOf(sketch));
}

function playbackOfFace(sketch: SketchWithOwner): CardPlayback | null {
  // 動くサムネイルがあるなら、それが動きを見せている。他人のコードを実行する
  // iframe の費用 (ADR 0040 の「費用」) を払う理由が無い (ADR 0042)。
  if (sketch.motionThumbnail !== null) return null;
  if (sketch.gistId === null || sketch.currentRevision === null) return null;
  return {
    sketchId: sketch.id,
    revision: sketch.currentRevision,
    layout:
      sketch.thumbnailLayout === null
        ? null
        : formatThumbnailLayout(sketch.thumbnailLayout),
  };
}

/**
 * 作品の一覧をカードに直す。
 *
 * サムネイルの URL は**配信オリジンの絶対 URL**にする。`/t/` は配信ホストからしか
 * 出ない (ADR 0014) ため。撮れていない作品 (`thumbnailRevision` が NULL) や、
 * 配信オリジンが未設定の環境では null に倒す — サムネイルが無くても一覧は成立するので、
 * 壊れた画像を出すより諦める方がよい。
 *
 * `showLive` はこの人にライブを見せてよいか (#1182。画面では `!Astro.locals.hideLive`)。偽なら
 * 印を付けず、サムネイルと動かす版も作品の顔にする。渡し忘れて漏らさないよう省略できない。
 */
export function toSketchCards(
  sketches: readonly SketchWithOwner[],
  thumbnailOrigin: string | null,
  showLive: boolean
): SketchCard[] {
  const absolute = (path: string): string | null =>
    thumbnailOrigin === null ? null : new URL(path, thumbnailOrigin).href;
  return sketches.map((stored) => {
    const sketch = showLive ? stored : withoutLive(stored, LIVE_HIDDEN);
    return cardOf(sketch, viewerFaceOf(sketch), absolute);
  });
}

/**
 * スタジオのページの「いま書いています」のカード (#858 / ADR 0131)。
 *
 * 公開のライブはほかの一覧と同じ (`toSketchCards`)。スタジオの所属者にだけ見せるライブ中の
 * 作品は、**編集中の最新の版をサムネイルに使い、ライブの印を付ける**。並べるのは所属者に
 * だけ返すページ (`private, no-store`) で、結び付きは呼ぶ側が絞ってある (`pickStudioLive`)。
 * 限定公開なのでカードでは動かさない (`playbackOf`)。
 */
export function toStudioLiveCards(
  sketches: readonly SketchWithOwner[],
  thumbnailOrigin: string | null
): SketchCard[] {
  const absolute = (path: string): string | null =>
    thumbnailOrigin === null ? null : new URL(path, thumbnailOrigin).href;
  return sketches.map((sketch) =>
    isStudioLive(sketch)
      ? {
          ...cardOf(sketch, faceOf(latestAsFace(sketch)), absolute),
          live: true,
          studioLive: true,
        }
      : cardOf(sketch, viewerFaceOf(sketch), absolute)
  );
}

/**
 * カード 1 枚。サムネイルと動かす版は作品の顔 (`face` — #679 / ADR 0108) から取り、
 * ライブの印・凍結は作品の今の状態 (`sketch`) から取る。
 */
function cardOf(
  sketch: SketchWithOwner,
  face: SketchWithOwner,
  absolute: (path: string) => string | null
): SketchCard {
  return {
    id: sketch.id,
    href: sketchPath(sketch.ownerLogin, sketch.id),
    title: sketch.title,
    ownerLogin: sketch.ownerLogin,
    ownerAvatarUrl: sketch.ownerAvatarUrl,
    updatedAt: sketch.updatedAt,
    // 鍵は作品の ID。Gist の ID は閲覧者に渡さない (#445)。
    thumbnailUrl:
      face.thumbnailRevision === null
        ? null
        : absolute(thumbnailPath(face.id, face.thumbnailRevision)),
    // 静止画と同じく配信オリジンの絶対 URL。静止画が無ければ出さない — poster の無い
    // 動画は読み込むまで空の枠になる。
    motionUrl:
      face.thumbnailRevision !== null && face.motionThumbnail !== null
        ? absolute(motionPath(face.id, face.motionThumbnail))
        : null,
    live: showsLiveMark(sketch),
    studioLive: false,
    frozen: sketch.gistDeletedAt !== null,
    playback: playbackOf(sketch),
  };
}

/**
 * コードを隠したピックのカード (#273 / ADR 0055)。
 *
 * 作品ページへのリンクを外し、動きだけを見せる。限定公開の作品でもホバー再生の在りかを
 * 渡すのは、ADR 0040 の「公開作品だけ」の例外 — スタジオのページは所属者向けで
 * `private, no-store` に配られ、ピックは数が少ないので、Worker まで来る取り直しの費用が
 * 小さい。動くサムネイルがあれば、今と同じくそちらが動きを見せる。
 */
export function hideCodeOfCard(
  card: SketchCard,
  sketch: SketchWithOwner
): SketchCard {
  return {
    ...card,
    href: null,
    playback: playbackIgnoringVisibility(sketch),
  };
}
