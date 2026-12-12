/**
 * 保存前の新規をどの下書きの置き場で開くかを決める (ADR 0113 決定 1・2・5)。
 *
 * URL が何を求めているか (`DraftRequest`) と、他のタブが握っている置き場から決める。
 * 読み書きとロックは外から渡す (テストで差し替える)。
 */

import { draftKey, type DraftSlot, type SketchDraft } from "./draft";

/** URL が保存前の新規について求めていること。 */
export type DraftRequest =
  /** `?draft=<ID>`: その新規の続き (読み直し・戻る)。 */
  | { readonly kind: "draft"; readonly newId: string }
  /** `?new`: 下書きを戻さず、テンプレートから書き始める (ADR 0115 決定 4)。 */
  | { readonly kind: "fresh" }
  /** 何も付けない `/edit`: どのタブにも開かれていない新規のうち最新を戻す (決定 5)。 */
  | { readonly kind: "latest" };

export interface OpenedNewDraft {
  /** 開いた置き場の ID。URL (`?draft=`) に載せる。 */
  readonly newId: string;
  /** 戻す中身。無ければ既定のテンプレートから始める。 */
  readonly draft: SketchDraft | null;
}

export interface OpenNewDraftDeps {
  /** 置き場を排他で握る。握れたら true。 */
  hold(key: string): Promise<boolean>;
  /** どこかのタブが握っている置き場のキー。 */
  held(): Promise<ReadonlySet<string>>;
  load(slot: DraftSlot): Promise<SketchDraft | null>;
  findLatest(
    held: ReadonlySet<string>
  ): Promise<{ readonly newId: string; readonly draft: SketchDraft } | null>;
  copy(draft: SketchDraft, to: DraftSlot): Promise<void>;
  createId(): string;
}

/**
 * 調べてから握るまでの間に別のタブに取られたとき、次の候補を探し直す回数。
 * 取り合いはタブを同時に開いたときだけ起きるので、数回で足りる。
 */
const LATEST_ATTEMPTS = 3;

export async function openNewDraft(
  request: DraftRequest,
  deps: OpenNewDraftDeps
): Promise<OpenedNewDraft> {
  if (request.kind === "draft") {
    const slot = { newId: request.newId };
    if (await deps.hold(draftKey(slot))) {
      return { newId: request.newId, draft: await deps.load(slot) };
    }
    // 他のタブが開いている (タブを複製した・破棄されたタブを開き直した)。1 つの置き場を
    // 書くのは 1 つのタブだけなので、中身を写した新しい置き場で開く (決定 2)。
    const draft = await deps.load(slot);
    const newId = await holdNew(deps);
    if (draft !== null) await deps.copy(draft, { newId });
    return { newId, draft };
  }

  if (request.kind === "latest") {
    for (let attempt = 0; attempt < LATEST_ATTEMPTS; attempt += 1) {
      const found = await deps.findLatest(await deps.held());
      if (found === null) break;
      if (await deps.hold(draftKey({ newId: found.newId }))) return found;
    }
  }

  return { newId: await holdNew(deps), draft: null };
}

/** 新しい ID を振って握る。振ったばかりの ID はどのタブも握っていない。 */
async function holdNew(deps: OpenNewDraftDeps): Promise<string> {
  const newId = deps.createId();
  await deps.hold(draftKey({ newId }));
  return newId;
}
