/**
 * エディタに当てる本人の CSS とスクリプト (#491 / ADR 0073 決定 2) の形と、書き出すファイルの形。
 *
 * この端末にだけ置き、サーバーへは送らない。端末をまたぐときは、本人がファイルで運ぶ。
 */

import type { EditorSettings } from "../settings/definitions";
import { sanitizeSettings } from "../settings/settings";

export interface EditorCustom {
  readonly css: string;
  readonly script: string;
  readonly scriptEnabled: boolean;
  /** 有効にするときの警告を読んだか。スクリプトをファイルから入れると、読み直しになる。 */
  readonly scriptAcknowledged: boolean;
}

export const EMPTY_CUSTOM: EditorCustom = {
  css: "",
  script: "",
  scriptEnabled: false,
  scriptAcknowledged: false,
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

const asText = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** 保存されている値を形にする。壊れた項目は空にし、スクリプトは無効に倒す。 */
export function sanitizeCustom(value: unknown): EditorCustom {
  const record = asRecord(value);
  const scriptAcknowledged = record.scriptAcknowledged === true;
  return {
    css: asText(record.css),
    script: asText(record.script),
    scriptEnabled: scriptAcknowledged && record.scriptEnabled === true,
    scriptAcknowledged,
  };
}

const FILE_FORMAT = "p5stage-editor";
const FILE_VERSION = 1;

/** 書き出すファイルの名前。 */
export const CUSTOM_FILE_NAME = "p5stage-editor.json";

/** 受け取るファイルの大きさの上限。手で書く CSS とスクリプトには十分で、取り違えた大きなファイルは読まない。 */
export const MAX_CUSTOM_FILE_BYTES = 1024 * 1024;

/** エディタの設定と、CSS・スクリプトをファイルの中身にする。スクリプトが有効かどうかは載せない。 */
export function exportCustom(
  settings: EditorSettings,
  custom: EditorCustom
): string {
  const file = {
    format: FILE_FORMAT,
    version: FILE_VERSION,
    settings,
    css: custom.css,
    script: custom.script,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export interface ImportedCustom {
  readonly settings: EditorSettings;
  readonly custom: EditorCustom;
}

/**
 * 書き出したファイルの中身を読む。このサービスのファイルでなければ null。
 *
 * **スクリプトはいつも無効で入る。** ファイルに何が書いてあっても、動かすには本人が警告を読んで
 * 有効にする。
 */
export function importCustom(text: string): ImportedCustom | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (record.format !== FILE_FORMAT || record.version !== FILE_VERSION)
    return null;
  return {
    settings: sanitizeSettings(record.settings),
    custom: {
      ...EMPTY_CUSTOM,
      css: asText(record.css),
      script: asText(record.script),
    },
  };
}
