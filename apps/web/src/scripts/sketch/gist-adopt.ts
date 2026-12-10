/**
 * 外部の Gist を作品として取り込む操作のクライアント側 (Phase 2-6)。
 *
 * GitHub を叩くのはサーバ (ADR 0010)。ここが相手にするのは自分のオリジンの API だけで、
 * 持つのは**失敗をその人の次の一手に変えること**。
 */

import type { SketchFiles } from "@p5stage/shared";

import { readFailureResponse } from "../legal/terms-required";
import type { ModerationHold } from "../../lib/moderation/report";
import type { ListingHold } from "../../lib/sketches/fingerprint";
import type { License } from "../../lib/sketches/license";
import { readLicense, readLicenseOptions } from "./license-change";
import type { SavedGist } from "./sketch-saver";
import {
  readListingHold,
  readModerationHold,
  readPublicity,
  type Publicity,
} from "./visibility-change";

/** 取り込めた作品。 */
export interface AdoptedSketch {
  readonly sketchId: string;
  readonly gist: SavedGist;
  readonly files: SketchFiles;
  /**
   * 取り込んだ作品の名前 (#41 の 3)。応答に無ければ null。
   *
   * 元は Gist の description (`titleFromDescription` が取り出す)。取り込んだ側で
   * 名前を作り直すと、同じ作品が別の名前で並ぶことになる。
   */
  readonly title: string | null;
  /** 取り込んだ作品の公開範囲 (Gist の公開・secret に従う — ADR 0012 の 4)。 */
  readonly publicity: Publicity | null;
  /**
   * 取り込んだ作品のライセンス (#289)。Gist に作者自身のライセンスがあれば未指定 (null)
   * で取り込まれる (上書きしないため — ADR 0044 の実装時の注記)。
   */
  readonly license: License | null;
  /**
   * 後から変えられる先。新しく取り込んだ作品は 5 つ全部だが、既に取り込んだ Gist を
   * 渡すとその作品が返り、派生なら縛られている。応答から読めなければ空 (変えさせない)。
   */
  readonly licenseOptions: readonly License[];
  /** 未指定で、Gist に作者自身のライセンスのファイルがあるか。 */
  readonly authorLicenseFile: boolean;
  /** 一覧に載せない理由 (#551 / ADR 0084)。載せてよい・読めなければ null。 */
  readonly listingHold: ListingHold | null;
  /** 運営の処分 (#451 / ADR 0085)。外していない・読めなければ null。 */
  readonly moderationHold: ModerationHold | null;
}

/** 取り込めなかった理由。利用者に見せる文言にする。 */
export class GistAdoptError extends Error {
  /** API のエラーの種類。通信の失敗など、応答が無いときは null。 */
  readonly code: string | null;
  /**
   * 利用規約への同意が要ると断られたときの、同意を求めている版 (#290)。
   * 同意してもらえれば、同じ取り込みをやり直せる。
   */
  readonly termsVersion: string | null;

  constructor(
    message: string,
    detail: {
      readonly code?: string | null;
      readonly termsVersion?: string | null;
    } = {}
  ) {
    super(message);
    this.name = "GistAdoptError";
    this.code = detail.code ?? null;
    this.termsVersion = detail.termsVersion ?? null;
  }
}

interface AdoptResponse {
  readonly sketch?: {
    readonly id?: string;
    readonly title?: string;
    readonly visibility?: unknown;
    readonly gistPublic?: unknown;
    readonly license?: unknown;
    readonly licenseOptions?: unknown;
    readonly authorLicenseFile?: unknown;
  };
  readonly gist?: SavedGist;
  readonly files?: SketchFiles;
}

/** 失敗の応答を、その人が次に何をすればいいか分かる理由にする。 */
async function describeFailure(response: Response): Promise<GistAdoptError> {
  const failure = await readFailureResponse(response);
  const message =
    failure.message ??
    (response.status === 401
      ? "取り込むにはログインが必要です"
      : `取り込めませんでした (${response.status})`);
  return new GistAdoptError(message, failure);
}

/** Gist を取り込む。失敗したら理由を持って投げる。 */
export async function adoptGist(ref: string): Promise<AdoptedSketch> {
  let response: Response;
  try {
    response = await fetch("/api/sketches/adopt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gist: ref }),
    });
  } catch {
    throw new GistAdoptError("取り込めませんでした。接続を確認してください");
  }

  if (!response.ok) throw await describeFailure(response);

  const body = (await response.json()) as AdoptResponse;
  const sketchId = body.sketch?.id;
  if (
    typeof sketchId !== "string" ||
    body.gist === undefined ||
    body.files === undefined
  ) {
    throw new GistAdoptError("取り込めませんでした (応答を解釈できません)");
  }

  const title = body.sketch?.title;
  return {
    sketchId,
    gist: body.gist,
    files: body.files,
    title: typeof title === "string" && title !== "" ? title : null,
    publicity: readPublicity(body.sketch),
    license: readLicense(body.sketch),
    licenseOptions: readLicenseOptions(body.sketch?.licenseOptions) ?? [],
    authorLicenseFile: body.sketch?.authorLicenseFile === true,
    listingHold: readListingHold(body.sketch),
    moderationHold: readModerationHold(body.sketch),
  };
}
