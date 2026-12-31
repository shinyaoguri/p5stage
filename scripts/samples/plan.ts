/**
 * サンプル作品の定義 (`catalog.ts`) から、D1 に流す SQL と R2 に置く中身を組み立てる。
 *
 * D1 にも R2 にもブラウザにも触らない純ロジック。書き込みは `scripts/seed-samples.ts`。
 *
 * **何度流しても同じ状態になる**ようにしてある。作品と利用者の行は消さずに上書きする
 * (`ON CONFLICT DO UPDATE`)。消して入れ直すと、手元でログインした自分が付けた
 * いいねやクラスへの参加が外部キーで消せなくなる。付属の行 (タグ・版の台帳・閲覧数・
 * サンプルの作者どうしのいいね・クラスの所属) は、サンプルの範囲だけ落としてから入れる。
 */

import { SEAL_ASSIGNMENTS } from "../../apps/web/src/lib/sketches/seal-sql.ts";
import {
  SAMPLE_STUDIO,
  SAMPLE_SKETCHES,
  SAMPLE_USERS,
  type SampleSketch,
} from "./catalog.ts";
import SAMPLE_STAGES from "./stages.json" with { type: "json" };

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * 再検証の時計。**遠い未来にして、GitHub へ確かめに行かせない。**
 *
 * サンプルの Gist は本物の GitHub に実在しない。確かめに行けば 404 が返り、作品が凍結される
 * (`apps/web/src/lib/sketches/delivery.ts` の `revalidate`)。デモモードで偽 GitHub に
 * 繋いでいても (`sampleGists` — ADR 0053)、確かめに行かない方が速く、本物の GitHub に
 * 繋いだ開発サーバでも同じ種が使える。
 */
export const NEVER_REVALIDATE = Date.UTC(9999, 11, 31);

/** サムネイルを撮るときの文書の大きさ。作品はどれも画面いっぱいの canvas を作る。 */
export const CAPTURE_VIEWPORT = { width: 800, height: 600 } as const;

/** 撮ったときの見え方 (`formatThumbnailLayout` の形)。カードのホバー再生が使う。 */
export const CAPTURE_LAYOUT = [
  CAPTURE_VIEWPORT.width,
  CAPTURE_VIEWPORT.height,
  0,
  0,
  CAPTURE_VIEWPORT.width,
  CAPTURE_VIEWPORT.height,
].join(",");

/** Gist ID (16 進 32 桁)。本物と同じ形にする (`/t/` が形で足切りする)。 */
export function sampleGistId(sketch: SampleSketch): string {
  return `5a3e${String(sketch.number).padStart(28, "0")}`;
}

/** リビジョン (16 進 40 桁)。`version` は 1 始まり。 */
export function sampleRevision(sketch: SampleSketch, version: number): string {
  const head = `5a3e${String(sketch.number).padStart(4, "0")}`;
  return `${head}${String(version).padStart(32, "0")}`;
}

/**
 * 作品の `index.html` と `style.css`。新規スケッチの既定 (`packages/shared` の
 * `DEFAULT_SKETCH_FILES`) と同じものを作る — 同じであることは単体テストが見る。
 *
 * shared を直に import しないのは、Node がこのスクリプトをそのまま実行するため
 * (shared は拡張子なしの import と属性なしの JSON import を使うので Node では読めない)。
 */
export function sampleTemplate(p5Version: string): Record<string, string> {
  const cdn = `https://cdn.jsdelivr.net/npm/p5@${p5Version}/lib/p5.min.js`;
  return {
    "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>sketch</title>
    <script src="${cdn}"></script>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <script src="sketch.js"></script>
  </body>
</html>
`,
    "style.css": `html,
body {
  margin: 0;
  padding: 0;
  overflow: hidden;
}

/* Center the canvas. Remove this rule to place it at the top left */
body {
  display: grid;
  place-items: center;
  height: 100vh;
}

canvas {
  display: block;
}
`,
  };
}

/** 作品の 1 版の中身 (R2 の `gists/<gistId>/<revision>.json`)。 */
export interface SampleObject {
  readonly sketchId: string;
  readonly gistId: string;
  readonly revision: string;
  readonly files: Readonly<Record<string, string>>;
}

/**
 * 各版の中身を組み立てる。`readSketch` は `sketches/` のファイルを読む (テストでは差し替える)。
 * `template` は新規スケッチの既定ファイル (`index.html` と `style.css` を借りる)。
 */
export function sampleObjects(
  template: Readonly<Record<string, string>>,
  readSketch: (file: string) => string
): SampleObject[] {
  return SAMPLE_SKETCHES.flatMap((sketch) =>
    sketch.versions.map((version, index) => ({
      sketchId: sketch.id,
      gistId: sampleGistId(sketch),
      revision: sampleRevision(sketch, index + 1),
      files: { ...template, "sketch.js": readSketch(version.file) },
    }))
  );
}

/** R2 に置くサムネイルの鍵。本体の `thumbnailKey` と同じ形にする。 */
export function sampleThumbnailKey(object: SampleObject): string {
  return `thumbs/${object.sketchId}/${object.revision}.png`;
}

/** 偽 GitHub に置く、サンプル作品の Gist 1 つ (デモモード — #326 / ADR 0053)。 */
export interface SampleGist {
  readonly gistId: string;
  /** 今の版。D1 の `current_revision` と R2 のコピーに合わせる。 */
  readonly revision: string;
  readonly description: string;
  readonly isPublic: boolean;
  readonly owner: { readonly id: number; readonly login: string };
  readonly files: Readonly<Record<string, string>>;
}

/**
 * 偽 GitHub (`e2e/fake-github/server.ts --samples`) に置く Gist を組み立てる。
 *
 * 置くのは**今の版だけ**。本体は Gist の最新しか読まず (`GET /gists/{id}`)、過去の版は
 * R2 のコピーから配るため。版の SHA を D1・R2 と揃えるので、サンプルから派生すると
 * 「親のどの版から派生したか」が種の版と一致する。
 *
 * **凍結のサンプルは置かない。** GitHub 側に Gist が無いのが凍結の正しい姿 (ADR 0026)。
 */
export function sampleGists(
  template: Readonly<Record<string, string>>,
  readSketch: (file: string) => string
): SampleGist[] {
  return SAMPLE_SKETCHES.filter((sketch) => sketch.frozen !== true).map(
    (sketch) => {
      const latest = sketch.versions.length;
      const version = sketch.versions[latest - 1];
      if (version === undefined)
        throw new Error(`版の無いサンプル: ${sketch.id}`);
      return {
        gistId: sampleGistId(sketch),
        revision: sampleRevision(sketch, latest),
        description: sketch.title,
        isPublic: sketch.visibility === "public",
        owner: { id: userId(sketch.owner), login: sketch.owner },
        files: { ...template, "sketch.js": readSketch(version.file) },
      };
    }
  );
}

/** SQL の文字列リテラル。 */
function text(value: string | null): string {
  return value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;
}

function num(value: number | null): string {
  return value === null ? "NULL" : String(value);
}

function userId(login: string): number {
  const user = SAMPLE_USERS.find((u) => u.login === login);
  if (user === undefined) throw new Error(`サンプルに無い利用者: ${login}`);
  return user.id;
}

function sketchById(id: string): SampleSketch {
  const sketch = SAMPLE_SKETCHES.find((s) => s.id === id);
  if (sketch === undefined) throw new Error(`サンプルに無い作品: ${id}`);
  return sketch;
}

/** n 日前の時刻。同じ日の版どうしが並ぶよう、0 日前は 1 時間前にする。 */
function daysAgo(now: number, days: number): number {
  return days === 0 ? now - HOUR_MS : now - days * DAY_MS;
}

const SAMPLE_USER_IDS = SAMPLE_USERS.map((u) => u.id).join(", ");
const SAMPLE_SKETCH_IDS = SAMPLE_SKETCHES.map((s) => text(s.id)).join(", ");

/**
 * D1 に流す SQL。
 *
 * `thumbnails` はサムネイルを置けた作品 ID の集合。撮れなかった作品はカードが
 * 灰色の枠になるだけで、ほかは変わらない。
 */
export function sampleSql(
  now: number,
  thumbnails: ReadonlySet<string>
): string {
  const lines: string[] = [
    "-- npm run seed:samples が生成する (scripts/samples/plan.ts)。",
  ];

  // 利用者。
  for (const user of SAMPLE_USERS) {
    lines.push(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
VALUES (${user.id}, ${text(user.login)}, NULL, ${now}, ${now})
ON CONFLICT(id) DO UPDATE SET login = excluded.login, avatar_url = NULL;`
    );
  }

  // 作品。親を先に入れる (`forked_from_sketch_id` が親を参照する)。
  for (const sketch of SAMPLE_SKETCHES) {
    const gistId = sampleGistId(sketch);
    const last = sketch.versions.length;
    const current = sampleRevision(sketch, last);
    const createdAt = daysAgo(now, sketch.versions[0]?.daysAgo ?? 0);
    const updatedAt = daysAgo(now, sketch.versions[last - 1]?.daysAgo ?? 0);
    const parent =
      sketch.forkedFrom === undefined ? null : sketchById(sketch.forkedFrom.id);
    const thumb = thumbnails.has(sketch.id);

    lines.push(
      `INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag, revision_checked_at,
   gist_deleted_at, thumbnail_revision, thumbnail_layout, motion_thumbnail,
   forked_from_sketch_id, forked_from_revision, license,
   deleted_at, content_purged_at, live_since,
   delivery_blocked_at, delivery_blocked_revision)
VALUES
  (${text(sketch.id)}, ${userId(sketch.owner)}, ${text(gistId)},
   ${text(sketch.title)}, ${text(sketch.description)}, ${text(sketch.visibility)},
   ${createdAt}, ${updatedAt}, ${text(current)}, '"sample"', ${NEVER_REVALIDATE},
   ${num(sketch.frozen === true ? updatedAt : null)},
   ${text(thumb ? current : null)}, ${text(thumb ? CAPTURE_LAYOUT : null)}, NULL,
   ${text(parent?.id ?? null)},
   ${text(parent === null || sketch.forkedFrom === undefined ? null : sampleRevision(parent, sketch.forkedFrom.version))},
   'CC-BY-4.0',
   NULL, NULL, NULL, NULL, NULL)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id,
  title = excluded.title, description = excluded.description,
  visibility = excluded.visibility, created_at = excluded.created_at,
  updated_at = excluded.updated_at, current_revision = excluded.current_revision,
  revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at,
  thumbnail_revision = excluded.thumbnail_revision,
  thumbnail_layout = excluded.thumbnail_layout, motion_thumbnail = NULL,
  forked_from_sketch_id = excluded.forked_from_sketch_id,
  forked_from_revision = excluded.forked_from_revision,
  license = excluded.license, listing_hold = NULL,
  deleted_at = NULL,
  content_purged_at = NULL, live_since = NULL,
  delivery_blocked_at = NULL, delivery_blocked_revision = NULL;`
    );

    // 版の台帳。履歴に並ぶのは中身 (R2) を置いた版だけ (ADR 0016)。
    lines.push(`DELETE FROM gist_revisions WHERE gist_id = ${text(gistId)};`);
    sketch.versions.forEach((version, index) => {
      lines.push(
        `INSERT INTO gist_revisions (gist_id, revision, created_at)
VALUES (${text(gistId)}, ${text(sampleRevision(sketch, index + 1))}, ${daysAgo(now, version.daysAgo)});`
      );
    });

    // 編集の回を区切り、作者以外にも見せる (#679 / ADR 0108)。区切りの時刻は台帳から
    // 写すので、台帳を入れた後に流す。
    lines.push(
      `UPDATE sketches SET ${SEAL_ASSIGNMENTS} WHERE id = ${text(sketch.id)};`
    );

    // タグ。
    lines.push(`DELETE FROM sketch_tags WHERE sketch_id = ${text(sketch.id)};`);
    sketch.tags.forEach((tag, position) => {
      lines.push(
        `INSERT INTO sketch_tags (sketch_id, tag, position)
VALUES (${text(sketch.id)}, ${text(tag)}, ${position});`
      );
    });
  }

  // いいね。**サンプルの作者どうしの分だけ**入れ直す (手元の自分が付けた分は残す)。
  lines.push(
    `DELETE FROM sketch_reactions
 WHERE sketch_id IN (${SAMPLE_SKETCH_IDS}) AND user_id IN (${SAMPLE_USER_IDS});`
  );
  for (const sketch of SAMPLE_SKETCHES) {
    sketch.likedBy.forEach((login, index) => {
      lines.push(
        `INSERT INTO sketch_reactions (sketch_id, user_id, kind, created_at)
VALUES (${text(sketch.id)}, ${userId(login)}, 'like', ${now - (index + 1) * HOUR_MS});`
      );
    });
  }

  // 閲覧数。直近 14 日に散らす (端数は今日へ)。
  lines.push(
    `DELETE FROM sketch_daily_views WHERE sketch_id IN (${SAMPLE_SKETCH_IDS});`
  );
  for (const sketch of SAMPLE_SKETCHES) {
    const perDay = Math.floor(sketch.views / 14);
    for (let day = 0; day < 14; day++) {
      const views = day === 0 ? sketch.views - perDay * 13 : perDay;
      if (views <= 0) continue;
      const date = new Date(now - day * DAY_MS).toISOString().slice(0, 10);
      lines.push(
        `INSERT INTO sketch_daily_views (sketch_id, day, views)
VALUES (${text(sketch.id)}, ${text(date)}, ${views});`
      );
    }
  }

  // 件数を行から数え直す (`reactions-store.ts` / `views-store.ts` の RECOUNT と同じ式)。
  lines.push(
    `UPDATE sketches
   SET like_count = (SELECT COUNT(*) FROM sketch_reactions r
                      WHERE r.sketch_id = sketches.id AND r.kind = 'like'),
       view_count = (SELECT COALESCE(SUM(v.views), 0) FROM sketch_daily_views v
                      WHERE v.sketch_id = sketches.id)
 WHERE id IN (${SAMPLE_SKETCH_IDS});`
  );

  lines.push(...studioSql(now), ...stagesSql(now));
  return `${lines.join("\n\n")}\n`;
}

/** 見本のステージ。会場の形とプロジェクタの置き方が 1 つずつ違う。並びは定義の順。 */
function stagesSql(now: number): string[] {
  return SAMPLE_STAGES.map((stage, index) => {
    const owner = SAMPLE_USERS[index % SAMPLE_USERS.length]!.id;
    const at = now - (index + 1) * HOUR_MS;
    return `INSERT INTO stages (id, owner_id, name, visibility, scene, created_at, updated_at)
VALUES (${text(stage.id)}, ${owner}, ${text(stage.name)}, 'public',
        ${text(JSON.stringify(stage.scene))}, ${at}, ${at})
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, name = excluded.name,
  visibility = excluded.visibility, scene = excluded.scene,
  updated_at = excluded.updated_at;`;
  });
}

function studioSql(now: number): string[] {
  const studio = SAMPLE_STUDIO;
  const host = userId(studio.owner);
  const lines: string[] = [
    `INSERT INTO studios
  (id, owner_id, title, description, invite_token, archived_at, created_at, updated_at)
VALUES (${text(studio.id)}, ${host}, ${text(studio.title)}, ${text(studio.description)},
        ${text(studio.inviteToken)}, NULL, ${now - 60 * DAY_MS}, ${now})
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, title = excluded.title,
  description = excluded.description,
  invite_token = excluded.invite_token, archived_at = NULL;`,
    // 所属。サンプルの人の分だけ入れ直す (招待 URL から入った手元の自分は残す)。
    `DELETE FROM studio_members
 WHERE studio_id = ${text(studio.id)} AND user_id IN (${SAMPLE_USER_IDS});`,
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
VALUES (${text(studio.id)}, ${host}, 'host', ${now - 60 * DAY_MS});`,
  ];
  for (const login of studio.members) {
    lines.push(
      `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
VALUES (${text(studio.id)}, ${userId(login)}, 'member', ${now - 55 * DAY_MS});`
    );
  }

  studio.collections.forEach((collection, position) => {
    const deadline =
      collection.deadlineDaysAgo === null
        ? null
        : now - collection.deadlineDaysAgo * DAY_MS;
    lines.push(
      `INSERT INTO studio_collections
  (id, studio_id, title, description, position, deadline_at, draft, created_at, updated_at)
VALUES (${text(collection.id)}, ${text(studio.id)}, ${text(collection.title)},
        ${text(collection.description)}, ${position}, ${num(deadline)},
        ${collection.draft ? 1 : 0}, ${now - 50 * DAY_MS}, ${now})
ON CONFLICT(id) DO UPDATE SET
  studio_id = excluded.studio_id, title = excluded.title,
  description = excluded.description, position = excluded.position,
  deadline_at = excluded.deadline_at, draft = excluded.draft;`,
      `DELETE FROM studio_entries
 WHERE collection_id = ${text(collection.id)} AND added_by IN (${SAMPLE_USER_IDS});`
    );
    for (const item of collection.items) {
      const sketch = sketchById(item.sketch);
      // ピックは主催が置き、entry は作品の作者が出す。
      const by = item.kind === "pick" ? host : userId(sketch.owner);
      lines.push(
        `INSERT INTO studio_entries
  (collection_id, sketch_id, added_by, added_at, added_revision, kind)
VALUES (${text(collection.id)}, ${text(sketch.id)}, ${by},
        ${daysAgo(now, item.daysAgo)},
        ${text(sampleRevision(sketch, sketch.versions.length))}, ${text(item.kind)});`
      );
    }
  });
  return lines;
}
