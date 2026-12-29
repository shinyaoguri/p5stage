/**
 * 作品を古い版に戻す (#1555 / ADR 1555)。作品ページの「この版に戻す」が呼ぶ。
 *
 * **履歴は書き換えない。** 古い版の中身を、エディタの保存と同じ口 (`PUT /api/sketches/:id/files`) から
 * 新しい版として保存する。同意・上限・競合・凍結の扱いも保存と同じになる。
 */

import { parseSketchFiles, type SketchFiles } from "@p5stage/shared";

import { EDITOR_SETTINGS_FILE } from "../../lib/sketches/editor-files";
import { sketchMessages } from "../../lib/i18n/sketch";
import { apiMessage, pageLocale } from "../ui/page-locale";
import { revisionUrl } from "./live-client";
import { sealEditSession } from "./seal-edit";

const t = sketchMessages(pageLocale());

/** 戻せなかった。`message` はそのまま画面に出す。 */
export class RestoreError extends Error {
  override readonly name = "RestoreError";
}

async function request(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new RestoreError(apiMessage(body) ?? t.restoreFailed);
  return body;
}

/** 応答の `gist.revision` (その時点の最新の版)。 */
function gistRevision(body: unknown): string {
  const revision = (body as { gist?: { revision?: unknown } | null } | null)
    ?.gist?.revision;
  if (typeof revision !== "string") throw new RestoreError(t.restoreFailed);
  return revision;
}

/**
 * `revision` の中身を最新の版として保存し、新しい版とその中身を返す。
 *
 * 中身は画面からではなく API から取る。SSR が出したコードは、HTML として読まれる間に先頭の改行などが
 * 変わりうる。保存の土台は、押した時点の最新の版 (画面が古くても、後から保存された版を巻き込まない)。
 */
export async function restoreRevision(
  sketchId: string,
  revision: string
): Promise<{ readonly revision: string; readonly files: SketchFiles }> {
  const path = `/api/sketches/${encodeURIComponent(sketchId)}/files`;
  const [past, latest] = await Promise.all([
    request(revisionUrl(sketchId, revision)),
    request(path, { cache: "no-store" }),
  ]);
  const files = parseSketchFiles((past as { files?: unknown } | null)?.files);
  if (files === null) throw new RestoreError(t.restoreFailed);

  const saved = await request(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files, baseRevision: gistRevision(latest) }),
  });
  if (EDITOR_SETTINGS_FILE in files) {
    // 設定を戻せなくても、作品は戻っている。設定の表は大きいので、要るときだけ読む。
    await import("../settings/settings-sync")
      .then(({ restoreSettings }) =>
        restoreSettings(sketchId, files[EDITOR_SETTINGS_FILE])
      )
      .catch(() => undefined);
  }
  // エディタを開いていないので、ここで区切ってほかの人にも出す (ADR 0108)。
  await sealEditSession(sketchId);
  return { revision: gistRevision(saved), files };
}
