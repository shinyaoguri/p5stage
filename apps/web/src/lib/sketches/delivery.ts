/**
 * 閲覧者へ中身を配るまでの道筋 (Phase 2-4 / ADR 0011)。
 *
 * **閲覧は GitHub を叩かない**。D1 のポインタ (`current_revision`) と R2 の不変
 * オブジェクトだけで閉じる。GitHub を叩くのは、まだコピーが無いときの埋め合わせと、
 * 古くなったポインタの確かめ直しに限る。おかげで GitHub の消費が閲覧数から
 * 切り離され、**実際に中身が変わった回数**に比例する形になる。
 *
 * どの道を通るかの判断は delivery-plan.ts (純ロジック)。ここは取得と書き込み。
 */

import { featureOffered } from "../release/required-feature";
import { requireGist } from "./gist-binding";
import { env, waitUntil } from "cloudflare:workers";
import type { SketchFiles } from "@p5stage/shared";
import { cachedData, together } from "../http/read-cache";
import { showsLiveMark } from "../live/presence";

import { unclaimedDigests } from "../assets/store";
import { checkManifest } from "../assets/manifest-check";
import {
  appAuth,
  fetchGistForDelivery,
  verifyGistIdentity,
  GistError,
  type GistAuth,
} from "../github/gist";
import { confirmGistGone, isGistNotFound } from "../github/gist-gone";
import {
  AuthConfigError,
  githubOrigins,
  readOAuthConfig,
} from "../session/context";

import { gateManifest, type DeliveryGate } from "./delivery-gate";
import { planDelivery } from "./delivery-plan";
import { readSyncState } from "./gist-outbox";
import { publishRevision } from "./publish";
import {
  defaultOlderRevisionsDeps,
  openGistRevision,
  type HistorySubject,
} from "./older-revisions";
import { findReplacement } from "./revision-aliases";
import { findRevision, shownAt } from "./revision-log";
import { getRevision } from "./revision-store";
import { isHiddenEntry, type HiddenSessions } from "./hidden-sessions";
import { faceOf, isSealedAt, type Sketch } from "./sketch";
import {
  markDeliveryBlocked,
  markGistDeleted,
  markRevisionChecked,
} from "./store";

/** 閲覧画面に渡す中身。 */
export type SketchContent =
  | { readonly kind: "unsaved" }
  /**
   * Gist が消えて凍結し、配れるコピーも無い (ADR 0026)。コピーがあれば `ready` で
   * 出す。
   */
  | { readonly kind: "deleted" }
  | {
      readonly kind: "ready";
      readonly files: SketchFiles;
      readonly revision: string;
    }
  /** この版では扱えない機能を使っている (#1237)。 */
  | { readonly kind: "needs_beta" }
  /** 今は出せない (GitHub 側の不調・設定不足)。作品は存在する。 */
  | { readonly kind: "unavailable"; readonly reason: string };

/** 配信用の資格。無ければ理由を持って投げる。 */
function deliveryAuth(): GistAuth {
  const config = readOAuthConfig();
  return appAuth(config.clientId, config.clientSecret);
}

/**
 * GitHub から取得した中身を配信に載せてよいか確かめる (#70)。
 *
 * **保存を経ずに配信へ入る経路には、保存と同じ所有の検査が要る。** 作者が
 * gist.github.com で `assets.json` に他人の sha256 を書けば、この 2 経路が閲覧の
 * たびにそれを R2 と参照台帳へ運び、配信 `/a/<sha256>/<name>` は D1 を引かないので
 * 実際に配られる (#65 と同じ結果に別経路から到達する)。ADR 0003 の「補足 (#65)」が
 * **まだ残っている経路**と書いたのがここ。
 *
 * 照会する所有者は**作品の持ち主**で迷いが無い。この中身は作者自身の Gist から
 * 来ていて、その Gist を正本にしているのはこの作品だけ (`gist_id` は UNIQUE)。
 */
async function gateContent(
  sketch: Sketch,
  files: SketchFiles
): Promise<DeliveryGate> {
  const check = checkManifest(files);
  if (check.kind !== "ok") return gateManifest(check, []);

  const unclaimed = await unclaimedDigests(
    env.DB,
    sketch.ownerId,
    check.digests
  );
  return gateManifest(check, unclaimed);
}

/**
 * GitHub から取って R2 とポインタを埋める。
 *
 * 書けたかどうかは見ない。**中身は手元にあるので閲覧者には配れる** — コピーを
 * 残せなかっただけなら、この閲覧を失敗にする理由が無い (次の閲覧がもう一度
 * 埋めにくる)。4-1 までは `storeRevision` の失敗が例外として上がり、配れるのに
 * `unavailable` へ化けていた。
 */
async function fill(sketch: Sketch, gistId: string): Promise<SketchContent> {
  // Gist へ後から送る作品 (#1014) の Gist は最新の版より遅れうる。読んで埋めると古い版を
  // 最新として配るので、埋めずに断る。コピーは版を受け取る前に必ず書いているので、
  // 無いのは R2 の不調で、次の閲覧でまた読みに来る。
  if ((await readSyncState(env.DB, gistId)) !== null) {
    return {
      kind: "unavailable",
      reason: "作品の中身を読めませんでした",
    };
  }

  // 手元に中身が無いので条件付きにしない (304 は「手元のものを使え」の意味で、
  // ここでは使えるものが無い)。
  await requireGist(env.DB, sketch);
  const result = await fetchGistForDelivery(
    githubOrigins().api,
    deliveryAuth(),
    gistId,
    null
  );
  if (result.kind === "unchanged") {
    return {
      kind: "unavailable",
      reason: "GitHub から中身を取得できませんでした",
    };
  }

  const { content } = result;
  verifyGistIdentity(content, gistId, sketch.ownerId);

  // 断るしかない中身しか無い。**配れる正しい版が手元に無い**ので、再検証と違って
  // 前の版へ退がることもできない (`revalidate` は退がる先がある)。
  const gate = await gateContent(sketch, content.files);
  if (gate.kind === "reject") {
    await markDeliveryBlocked(env.DB, sketch.id, content.revision, Date.now());
    return {
      kind: "unavailable",
      reason: "所有していないアセットを参照しています",
    };
  }

  await publishRevision(
    sketch.id,
    gistId,
    content.revision,
    content.files,
    result.etag,
    // コピーが無い作品を閲覧で埋めた。エディタの回の外で版が進んだので区切る (#679)。
    true,
    // 読み始めた時点の版が今も配信の版なら進める (#778)。取りに行っている間に保存が
    // 新しい版を載せていれば空振りし、古い今の Gist で戻さない。
    { committedAt: content.committedAt, expected: sketch.currentRevision }
  );

  return { kind: "ready", files: content.files, revision: content.revision };
}

/**
 * ポインタを確かめ直す。**表示の裏で走らせる**ので、失敗しても何も言わない。
 *
 * 304 なら時計だけ進める (レート制限は消費していない)。変わっていれば新しい
 * リビジョンを書いてポインタを進める。消えていれば、もう一度確かめてから
 * tombstone を立てる (凍結は取り消せないので 1 回の 404 では決めない — ADR 0026)。
 */
async function revalidate(sketch: Sketch, now: number): Promise<void> {
  if (sketch.gistId === null) return;

  try {
    // Gist へ後から送る作品 (#1014) は、遅れた Gist を「作者が GitHub で直接編集した版」と
    // 取り違えると、最新の版を巻き戻して区切りまで打つ。読まずに時計だけ進める。外での直接の
    // 編集は送り手が先端の照合で見つけて止める (`diverged`)。Gist の消失も送り手が確かめる。
    if ((await readSyncState(env.DB, sketch.gistId)) !== null) {
      await markRevisionChecked(env.DB, sketch.id, now);
      return;
    }

    await requireGist(env.DB, sketch);
    const result = await fetchGistForDelivery(
      githubOrigins().api,
      deliveryAuth(),
      sketch.gistId,
      sketch.revisionEtag
    );

    if (result.kind === "unchanged") {
      await markRevisionChecked(env.DB, sketch.id, now);
      return;
    }

    // 作者が GitHub 側で直接編集した分。**ここも版が進む経路**なので、保存と
    // 同じ道を通して知らせまで出す (進行点は `publishRevision` の 1 つ)。
    const { content } = result;
    verifyGistIdentity(content, sketch.gistId, sketch.ownerId);

    // 所有していない blob を参照していれば**版を進めない** (#70)。閲覧者は直前の
    // 正しい版を見続けるので作品は止まらず、配らない以上その版を参照台帳で守る
    // 理由も無い。作者にはエディタで知らせる (このフラグがその置き場)。
    const gate = await gateContent(sketch, content.files);
    if (gate.kind === "reject") {
      await markDeliveryBlocked(env.DB, sketch.id, content.revision, now);
      return;
    }

    await publishRevision(
      sketch.id,
      sketch.gistId,
      content.revision,
      content.files,
      result.etag,
      // 区切るのは作者が GitHub 側で直接編集した分だけ (#679)。エディタの保存は ETag を
      // 持たない (`null`) ので、保存の直後の再検証は条件付きにならず、作者の最新の版を
      // そのまま取ってくる。それは編集の回の途中の版で、ここで区切ると伏せた版が出てしまう。
      content.revision !== sketch.currentRevision,
      // 確かめ始めた時点の版が今も配信の版なら進める (#778)。確かめている間に保存が
      // 新しい版を載せていれば空振りし、知らせも出さない。
      { committedAt: content.committedAt, expected: sketch.currentRevision }
    );
  } catch (error) {
    if (isGistNotFound(error)) {
      if (
        await confirmGistGone(() => recheckForDelivery(sketch.gistId ?? ""))
      ) {
        await markGistDeleted(env.DB, sketch.id, now);
      }
      return;
    }
    // それ以外 (レート制限・障害・設定不足) は次の閲覧でやり直す。
    // 今出している中身は正しいので、閲覧者に見せる話は何も無い。
  }
}

/** 消えたかどうかの確かめ直し。手元のコピーと比べない (条件付きにしない)。 */
async function recheckForDelivery(gistId: string): Promise<unknown> {
  return fetchGistForDelivery(
    githubOrigins().api,
    deliveryAuth(),
    gistId,
    null
  );
}

/** GitHub 由来の失敗を、閲覧者に見せる言葉へ移す。 */
function unavailableReason(error: unknown): string {
  if (error instanceof AuthConfigError) {
    return "配信の設定が未完了です";
  }
  if (error instanceof GistError) {
    return error.kind === "rate_limit"
      ? "混み合っています。少し時間をおいて開き直してください"
      : "GitHub から中身を取得できませんでした";
  }
  throw error;
}

/**
 * 閲覧者へ渡す中身を用意する。
 *
 * R2 にコピーがあれば GitHub には行かない。コピーが無い (2-3 以前に保存された作品・
 * R2 側で失われた) ときだけ取りに行って埋め直す。
 */
export async function resolveSketchContent(
  sketch: Sketch,
  now: number,
  publicRevision?: string | null
): Promise<SketchContent> {
  if (!featureOffered(sketch.requiredFeature)) return { kind: "needs_beta" };
  const plan = planDelivery(sketch, now);
  if (plan.kind === "unsaved") return plan;

  // planDelivery が unsaved を除いているので必ずある。型を絞るための確認。
  const gistId = sketch.gistId;
  if (gistId === null) return { kind: "unsaved" };

  // 凍結した作品は最後の版を R2 から出すだけ。GitHub へは行かず、埋め直しもしない
  // (埋め直す先の Gist がもう無い)。
  if (plan.kind === "deleted") {
    if (plan.revision === null) return { kind: "deleted" };
    const files = await getRevision(
      { db: env.DB, bucket: env.CONTENT },
      gistId,
      plan.revision
    );
    return files === null
      ? { kind: "deleted" }
      : { kind: "ready", files, revision: plan.revision };
  }

  try {
    if (plan.kind === "serve") {
      const files = await readCopy(
        gistId,
        plan.revision,
        sketch,
        publicRevision === plan.revision
      );
      if (files !== null) {
        if (plan.revalidate) waitUntil(revalidate(sketch, now));
        return { kind: "ready", files, revision: plan.revision };
      }
      // ポインタはあるのにコピーが無い。埋め直して自分で治る。ただし編集の回の途中なら
      // 埋め直さない — 取ってくる今の Gist は、まだ伏せている作者の最新 (#679)。
      if (!plan.sealed) {
        return {
          kind: "unavailable",
          reason: "作品の中身を読み出せませんでした",
        };
      }
    }

    return await fill(sketch, gistId);
  } catch (error) {
    if (isGistNotFound(error)) {
      if (await confirmGistGone(() => recheckForDelivery(gistId))) {
        await markGistDeleted(env.DB, sketch.id, now);
        return { kind: "deleted" };
      }
      return {
        kind: "unavailable",
        reason: "GitHub から中身を取得できませんでした",
      };
    }
    return { kind: "unavailable", reason: unavailableReason(error) };
  }
}

/**
 * 作品の顔のコピーを、手元にあるときだけ読む。GitHub へは行かず、埋め直しも確かめ直しもしない。
 * 読めなければ null。別の作品のページで比べるためのもので、中身を閲覧者へ出す道には使わない。
 */
export async function readFaceCopy(
  sketch: Sketch
): Promise<SketchFiles | null> {
  const { gistId, currentRevision } = faceOf(sketch);
  if (gistId === null || currentRevision === null) return null;
  try {
    return await readCopy(
      gistId,
      currentRevision,
      sketch,
      sketch.publishedRevision === currentRevision
    );
  } catch {
    return null;
  }
}

/** 公開が確定した不変の版だけ。D1 の作品と版の確認は毎回行う。 */
function readCopy(
  gistId: string,
  revision: string,
  sketch: Sketch | undefined,
  sealed: boolean
) {
  const load = () =>
    getRevision({ db: env.DB, bucket: env.CONTENT }, gistId, revision);
  if (sketch?.visibility !== "public") return load();
  const key = "revision/" + encodeURIComponent(gistId) + "/" + revision;
  if (sealed) return cachedData(key, load, 86400);
  // 未確定の通知が一斉に届くときは、進行中の R2 読み取りだけをまとめる。
  return showsLiveMark(sketch) ? together(key, load) : load();
}

/** 過去の版を開いたときの中身 (Phase 4-1)。 */
export type RevisionContent =
  /** 台帳にも Gist の一覧にもない版。作品ページと同じ 404 に揃える。 */
  | { readonly kind: "unknown" }
  /** 台帳にはあるが、R2 のコピーが読めない。作品は存在する。 */
  | { readonly kind: "gone"; readonly revision: string }
  /**
   * Gist から取る版だが、今は取れない (障害・レート制限・Gist の消失 — #701)。
   * 最新の中身をその版として出さない (ADR 0016)。
   */
  | {
      readonly kind: "unavailable";
      readonly revision: string;
      readonly reason: string;
    }
  | {
      readonly kind: "ready";
      readonly files: SketchFiles;
      readonly revision: string;
      /**
       * 版の時刻。台帳の版は p5stage がコピーを持った時刻 (ADR 0016)、Gist から取った版は
       * GitHub のコミット時刻。
       */
      readonly createdAt: number;
      /** 見せる時刻 (`revision-log.ts` の `shownAt`)。Gist から取った版は `createdAt` と同じ。 */
      readonly shownAt: number;
      /** どこから出したか。`copy` は p5stage のコピー、`gist` は作者の Gist (#701)。 */
      readonly source: "copy" | "gist";
    };

/**
 * 過去の版の中身を用意する (Phase 4-1 / ADR 0016)。
 *
 * **`resolveSketchContent` と道を分けてある。** あちらはコピーが無ければ GitHub から
 * 取って埋めるが、その埋め合わせが取ってくるのは**今の Gist** なので、過去の版の
 * 解決に流用すると「古い版のラベルで最新の中身」を配ることになる。存在しない版を
 * 並べた要求のたびに GitHub を叩く形にもなり、閲覧経路から GitHub を外した
 * ADR 0011 がクエリ 1 つで無効化される。
 *
 * したがって台帳にある版は **D1 の台帳と R2 だけで閉じる**。配信のポインタも
 * 書き換えず、再検証も仕掛けない (過去を見ている閲覧者に最新を確かめさせる理由が無い)。
 *
 * 台帳に無い版は、`history` を渡されたときだけ作者の Gist から**その SHA の版**を取る
 * (#701 / ADR 0109 決定 3 — `older-revisions.ts`)。今の Gist を取る埋め合わせとは別の道で、
 * 一覧に載っていない SHA では GitHub の中身の API を呼ばない。`history` を渡さない
 * 呼び出し (スタジオの差分) は今までどおり台帳と R2 だけで閉じる。
 *
 * **返す版 (`revision`) は、頼んだ版と違うことがある。** 競合の解消で付け直され、旧い版のコピーが
 * もう無い版は、付け直した後の版を返す (#1173 — `revision-aliases.ts`)。旧い版の中身だと偽らない
 * よう、新しい ID を添える。
 *
 * `hidden` は相手に伏せる、引っ込めた回 (#1499 — `readHiddenSessions`)。台帳にある版だけをここで見る。
 * Gist から取る版は `history` が同じものを持つ。
 */
export async function resolveRevisionContent(
  gistId: string,
  revision: string,
  visibleThrough?: number | null,
  history?: HistorySubject | null,
  sketch?: Sketch,
  hidden: HiddenSessions | null = null
): Promise<RevisionContent> {
  // URL から来た値なので、R2 を引く前に台帳を通す。
  const entry = await findRevision(env.DB, gistId, revision);
  if (entry === null) {
    // 台帳に無い (N より古い) 版は作者の Gist から取る (#701 / ADR 0109 決定 3)。
    // 取りに行くのは Gist の一覧で作品の顔より古い位置に見つかった SHA だけ。
    if (history === undefined || history === null || history.gistId !== gistId)
      return { kind: "unknown" };
    // 付け直した版の旧い ID は Gist にも無い。付け直した後の版を開く (#1173)。引いた先は
    // 辿り切った版なので、もう一度辿ることはない。
    const replacement = await findReplacement(env.DB, gistId, revision);
    if (replacement !== null && replacement !== revision) {
      return resolveRevisionContent(
        gistId,
        replacement,
        visibleThrough,
        history,
        sketch,
        hidden
      );
    }
    const opened = await openGistRevision(
      defaultOlderRevisionsDeps(),
      history,
      revision
    );
    switch (opened.kind) {
      case "absent":
        return { kind: "unknown" };
      case "unavailable":
        return { kind: "unavailable", revision, reason: opened.reason };
      case "ready":
        return {
          kind: "ready",
          files: opened.files,
          revision,
          createdAt: opened.entry.createdAt,
          shownAt: opened.entry.createdAt,
          source: "gist",
        };
    }
  }
  // 作者以外には、編集の回の区切りまでに載った版だけを見せる (#679 / ADR 0108)。
  // 伏せている版は台帳に無い版と同じ 404 に揃える (版の存在を漏らさない)。
  // `undefined` は絞らない (作者・ライブ中・スタジオに出した版の差分)。
  if (
    visibleThrough !== undefined &&
    (visibleThrough === null || entry.createdAt > visibleThrough)
  ) {
    return { kind: "unknown" };
  }
  if (isHiddenEntry(hidden, entry)) return { kind: "unknown" };

  const files = await readCopy(
    gistId,
    revision,
    sketch,
    sketch !== undefined && isSealedAt(sketch, entry.createdAt)
  );
  // コピーが失われていても埋め直さない。埋め直せるのは今の版だけで、過去の版の
  // 中身は GitHub の Gist API からしか取れない (= 閲覧経路が GitHub に戻る)。
  if (files === null) return { kind: "gone", revision };

  return {
    kind: "ready",
    files,
    revision,
    createdAt: entry.createdAt,
    shownAt: shownAt(entry),
    source: "copy",
  };
}
