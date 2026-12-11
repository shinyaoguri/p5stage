/**
 * 作品の中身の指紋 (#450 / ADR 0084)。
 *
 * 「雛形のまま」「派生元から何も変えていない」作品を一覧に載せないために、中身が
 * **書き手の手で変わったか**だけを比べる。比べるのは保存のたび 1 回 (`publishRevision`)
 * で、結果は sketches の列に持つ (一覧の問い合わせで毎回計算しない)。
 *
 * D1 にも DOM にも触らない純ロジック。
 *
 * ## 正規化
 *
 * 空白とコメントだけの違いは「変えていない」と数える。改行や字下げを整えただけ・
 * コメントを足しただけでは一覧に載らない。加えて、`index.html` が読み込む p5.js の版
 * (`p5@<版>`) を畳む。既定のテンプレートの版は Dependabot で上がる (ADR 0030) ので、
 * 版ごと比べると、古い版のテンプレートで作った作品を雛形と見分けられない。
 *
 * コメントの除去は字句を解析しない近似で、文字列の中の `//` や `/*` も削る。
 * 使い道は「一致するか」だけなので、近似が外れても**中身が違う作品を雛形と見誤る**
 * ことはほぼ無い。見誤るには、書き足した部分が丸ごと削れたうえで、残りが雛形
 * (または派生元) と一致する必要がある。削りすぎた結果が食い違えば、ただ「変えた」と
 * 数えて一覧に載るだけで済む。
 */

import {
  DEFAULT_SKETCH_FILES,
  PAST_DEFAULT_SKETCH_FILES,
  sha256Hex,
  type SketchFiles,
} from "@p5stage/shared";

/** 一覧に載せない理由 (`sketches.listing_hold` — migrations/0037)。 */
export type ListingHold = "template" | "unchanged_fork";

/** 版ごとに出す判定の材料。`setCurrentRevision` が同じ文で列へ書く。 */
export interface ContentVerdict {
  /** 中身の指紋。派生した時点の指紋 (`forked_from_digest`) と比べる。 */
  readonly fingerprint: string;
  /** 新規作成の既定テンプレートのままか。 */
  readonly template: boolean;
}

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const LINE_COMMENT = /\/\/[^\n]*/g;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const P5_VERSION = /p5@[^/"'\s]+/g;
const WHITESPACE = /\s+/g;

/** 1 ファイルを、空白・コメント・p5.js の版の違いを落とした形にする。 */
export function normalizeFile(name: string, content: string): string {
  const lower = name.toLowerCase();
  let text = content;
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
    text = text.replace(BLOCK_COMMENT, "").replace(LINE_COMMENT, "");
  } else if (lower.endsWith(".css")) {
    text = text.replace(BLOCK_COMMENT, "");
  } else if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    text = text.replace(HTML_COMMENT, "");
  }
  return text.replace(P5_VERSION, "p5@").replace(WHITESPACE, "");
}

/**
 * 中身の指紋。ファイル名で並べ、正規化した中身と組にして sha256 を取る。
 *
 * ファイル名は正規化しない (ファイルを足す・消す・改名するのは変更)。
 */
export async function contentFingerprint(files: SketchFiles): Promise<string> {
  const entries = Object.keys(files)
    .sort()
    .map((name) => [name, normalizeFile(name, files[name] ?? "")]);
  return await sha256Hex(new TextEncoder().encode(JSON.stringify(entries)));
}

let templateFingerprints: Promise<ReadonlySet<string>> | null = null;

/** 今と過去の既定テンプレートの指紋。古いテンプレートのままの作品も雛形と数える。 */
async function loadTemplateFingerprints(): Promise<ReadonlySet<string>> {
  const all = [DEFAULT_SKETCH_FILES, ...PAST_DEFAULT_SKETCH_FILES];
  return new Set(await Promise.all(all.map(contentFingerprint)));
}

/** 版の判定の材料を作る。 */
export async function contentVerdict(
  files: SketchFiles
): Promise<ContentVerdict> {
  templateFingerprints ??= loadTemplateFingerprints();
  const fingerprint = await contentFingerprint(files);
  return {
    fingerprint,
    template: (await templateFingerprints).has(fingerprint),
  };
}
