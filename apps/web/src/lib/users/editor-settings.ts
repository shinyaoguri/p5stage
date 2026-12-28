/**
 * アカウントで揃えるエディタの設定 (#1571 / ADR 1571)。
 *
 * 持つのは、既定から変えた項目だけ。どの項目があり、値が何を意味するかは画面の側
 * (`scripts/settings/`) が決め、読んだときに検証して壊れた値を既定に倒す。ここは形と大きさだけを見る。
 * 項目の表をここにも持つと、版の違うタブが知らない項目を消してしまう。
 */

export type AccountSettings = Readonly<
  Record<string, string | number | boolean>
>;
/** 変えた項目。null は既定に戻した (= 消す)。 */
export type AccountSettingsPatch = Readonly<
  Record<string, string | number | boolean | null>
>;

const KEY = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const MAX_TEXT_LENGTH = 256;
/** 1 人分の上限。全項目を変えても 2KB ほどなので、余裕を見た値。 */
export const MAX_ACCOUNT_SETTINGS_LENGTH = 8192;

function isValue(value: unknown): value is string | number | boolean | null {
  if (typeof value === "string") return value.length <= MAX_TEXT_LENGTH;
  return value === null || typeof value === "boolean" || Number.isFinite(value);
}

/** 要求の本文を読む。形が違えば null。 */
export function parseSettingsPatch(body: unknown): AccountSettingsPatch | null {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return null;
  return Object.entries(body).every(
    ([key, value]) => KEY.test(key) && isValue(value)
  )
    ? (body as AccountSettingsPatch)
    : null;
}

/** まだ一度も揃えていなければ null。 */
export async function loadAccountSettings(
  db: D1Database,
  userId: number
): Promise<AccountSettings | null> {
  const row = await db
    .prepare("SELECT editor_settings AS settings FROM users WHERE id = ?")
    .bind(userId)
    .first<{ settings: string | null }>();
  return row === null || row.settings === null
    ? null
    : (JSON.parse(row.settings) as AccountSettings);
}

/**
 * 変えた項目だけを重ねる。2 台から同時に届いても、別の項目どうしは消し合わない。
 * 上限を超えるなら書かずに false。
 */
export async function patchAccountSettings(
  db: D1Database,
  userId: number,
  patch: AccountSettingsPatch
): Promise<boolean> {
  const { meta } = await db
    .prepare(
      `UPDATE users
          SET editor_settings = json_patch(coalesce(editor_settings, '{}'), ?1)
        WHERE id = ?2
          AND length(json_patch(coalesce(editor_settings, '{}'), ?1)) <= ?3`
    )
    .bind(JSON.stringify(patch), userId, MAX_ACCOUNT_SETTINGS_LENGTH)
    .run();
  return meta.changes > 0;
}
