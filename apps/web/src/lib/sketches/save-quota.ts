/**
 * 利用者ごとの Gist への保存の上限 (#960 / ADR 0148)。
 *
 * 数秒ごとに実行し続けると、自動保存の PATCH が GitHub の二次レート制限 (内容を作る操作は
 * 500 回/時が目安) に届く。当たると、その人の他のアプリまで巻き込み、待つ間の途中の版も失う
 * (ADR 0010 の #705 の補足)。当たる前に p5stage の側で 360 回/時に抑える。全版を残す仕組み
 * (#909・#911・#913) が入るまでのつなぎ。
 *
 * - **利用者で合算する。** 作品・タブ・自動保存と手動保存の別を問わない。GitHub の制限は
 *   トークン (人) に掛かるため
 * - **数えるのは既にある Gist への保存 (PATCH) だけ。** 初回の作成は本人の明示の操作に限られ
 *   (ADR 0010 決定 5)、作品の数より多くは起きない
 * - **窓は直近 1 時間をずらしながら見る。** 毎時 0 分で数え直す形だと、境の前後で 2 倍まで通る
 * - **数える側の不調では止めない。** 上限は備えで、保存そのものの正しさは別の所が守る
 *
 * **上限は経路ごとに分けて数える** (#1228)。Gist へ後から送る保存 (`push`) は、保存のたびには
 * GitHub へ書かないので、GitHub の制限に合わせた 360 回を当てる理由が無い。通信が戻って溜まった
 * 版を順に送っても止まらないよう広く取り、p5stage の書き込みが際限なく増えない備えだけを残す。
 *
 * Workers の rate limiting binding は期間が 60 秒までで、数も拠点ごとの概算なので使わない。
 * 1 時間を正確に数えるため D1 に 1 回 1 行を書く (`gist_save_slots` — マイグレーション 0061)。
 *
 * **数えるのは版の数** (#913)。まとめて受け取った保存も行は 1 つだけ書き、版の数を `versions` に持つ。
 */

/** 1 時間あたりの保存の上限。GitHub の目安 (500 回/時) に、他のアプリの分の余裕を残す。 */
export const GIST_SAVE_LIMIT = 360;

/**
 * Gist へ後から送る経路の、1 時間あたりの保存の上限 (#1228)。3 秒に 1 回の実行を 1 時間続けられる。
 */
export const PUSH_SAVE_LIMIT = 1200;

/** 保存を受ける経路。`patch` は GitHub へ直接書き、`push` は p5stage が受けて後から送る。 */
export type SaveRouteKind = "patch" | "push";

const LIMITS: Readonly<Record<SaveRouteKind, number>> = {
  patch: GIST_SAVE_LIMIT,
  push: PUSH_SAVE_LIMIT,
};

/** 数える窓の長さ (ミリ秒)。 */
export const GIST_SAVE_WINDOW_MS = 60 * 60 * 1000;

export type GistSaveReservation =
  | { readonly ok: true }
  /** 上限に達した。`retryAfterSeconds` 秒たてば、次の 1 回の枠が空く。 */
  | { readonly ok: false; readonly retryAfterSeconds: number };

/**
 * この利用者の保存を `versions` 版ぶん数える。上限を超えるなら数えずに、その分の枠が空くまでの秒数を
 * 返す (一部だけを通すことはしない)。
 *
 * 判定と記録は 1 つの文で行う。複数のタブから同時に来ても、上限を超えて通さない
 * (D1 は文ごとに直列に走る)。D1 が例外を投げたら記録して通す。
 */
export async function reserveGistSave(
  db: D1Database,
  userId: number,
  now: number,
  route: SaveRouteKind = "patch",
  limit: number = LIMITS[route],
  versions = 1
): Promise<GistSaveReservation> {
  const since = now - GIST_SAVE_WINDOW_MS;
  try {
    const inserted = await db
      .prepare(
        `INSERT INTO gist_save_slots (user_id, saved_at, route, versions)
         SELECT ?1, ?2, ?5, ?6
         WHERE (
           SELECT COALESCE(SUM(versions), 0) FROM gist_save_slots
           WHERE user_id = ?1 AND saved_at > ?3 AND route = ?5
         ) + ?6 <= ?4
         RETURNING id`
      )
      .bind(userId, now, since, limit, route, versions)
      .first<{ id: number }>();

    if (inserted !== null) {
      // 窓を出た行は要らない。利用者ごとに上限の数ほどしか残らない。
      await db
        .prepare(
          "DELETE FROM gist_save_slots WHERE user_id = ?1 AND saved_at <= ?2"
        )
        .bind(userId, since)
        .run();
      return { ok: true };
    }

    return {
      ok: false,
      retryAfterSeconds: await secondsUntilFree(
        db,
        userId,
        now,
        route,
        limit - versions
      ),
    };
  } catch (error) {
    console.error("gist-save-quota", error);
    return { ok: true };
  }
}

/**
 * 窓の中の版の数が `room` 以下になるまでの秒数。それより新しい行の版の数が `room` に収まる、最初の行が
 * 窓を出る時刻まで。上限を下げた直後のように行数が上限を超えていても、その分だけ先の行を見る。
 */
async function secondsUntilFree(
  db: D1Database,
  userId: number,
  now: number,
  route: SaveRouteKind,
  room: number
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT saved_at FROM (
         SELECT id, saved_at,
                SUM(versions) OVER (ORDER BY saved_at DESC, id DESC) - versions AS newer
           FROM gist_save_slots
          WHERE user_id = ?1 AND saved_at > ?2 AND route = ?3)
        WHERE newer <= ?4
        ORDER BY saved_at, id LIMIT 1`
    )
    .bind(userId, now - GIST_SAVE_WINDOW_MS, route, Math.max(0, room))
    .first<{ saved_at: number }>();
  if (row === null) return 1;
  const freeAt = Number(row.saved_at) + GIST_SAVE_WINDOW_MS;
  return Math.max(1, Math.ceil((freeAt - now) / 1000));
}

/**
 * 上限に達したときの応答。`Retry-After` は次の枠が空くまでの秒数。
 *
 * 形は GitHub の制限 (`github_rate_limit` — ADR 0010 の #705 の補足) と揃え、エディタは
 * 同じ待ち方 (送らずに最後の実行だけを持ち、空いたら 1 回送る) をする。種類を分けるのは、
 * 知らせる文言と、待ちを倍々に延ばすか (こちらは空く時刻が分かっているので延ばさない) が違うため。
 */
export function gistSaveLimitedResponse(
  retryAfterSeconds: number,
  route: SaveRouteKind = "patch"
): Response {
  return Response.json(
    {
      error: "save_rate_limit",
      message: `保存の回数が 1 時間あたりの上限 (${LIMITS[route]} 回) に達しました。少し待ってからお試しください`,
    },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(retryAfterSeconds),
      },
    }
  );
}
