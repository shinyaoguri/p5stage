/**
 * マッピングを 1 件送る (#1495)。DOM には触らない。
 *
 * 会場の回線は、保存が届いた後の返事だけを落とすことがある。そのまま送り直すと、新しいものを二重に
 * 作り、上書きは自分の保存を「別の画面の変更」と取り違える。返事の無かったものを覚えておき、
 * 次に送る前に、届いていなかったかを確かめる。
 */

import { parseCastMapping } from "@p5stage/shared";

import type {
  MappingInput,
  MappingSummary,
  StoredMapping,
} from "../../lib/cast/mappings";
import type { Answer, CastApi } from "./cast-api";

type MappingApi = Pick<
  CastApi,
  "ownMappings" | "mapping" | "createMapping" | "updateMapping"
>;

/** 保存した側は、読めた形にそろえてから持つ。同じ形にそろえて比べる。 */
const formOf = ({ name, mapping }: Pick<MappingInput, "name" | "mapping">) =>
  JSON.stringify([name, parseCastMapping(mapping)]);

export class MappingSender {
  readonly #api: MappingApi;
  /** 送ったのに、返事の無かったもの。 */
  readonly #lost = new Set<string>();

  constructor(api: MappingApi) {
    this.#api = api;
  }

  /** `target` を上書きする。null なら新しく作る。`known` は、作ってあると分かっているもの。 */
  async send(
    stage: string,
    target: MappingSummary | null,
    known: readonly MappingSummary[],
    input: MappingInput
  ): Promise<Answer<StoredMapping>> {
    let current = target;
    if (current === null && this.#lost.size > 0) {
      const arrived = await this.#created(stage, known);
      if (!arrived.ok) return arrived;
      current = arrived.value;
    }
    let answer = await this.#put(stage, current, input);
    if (
      !answer.ok &&
      answer.refusal.kind === "conflict" &&
      current !== null &&
      this.#lost.size > 0
    ) {
      const now = await this.#api.mapping(current.id);
      if (!now.ok) return now;
      if (this.#mine(now.value))
        answer = await this.#put(stage, now.value, input);
    }
    if (answer.ok) this.#lost.clear();
    else if (answer.refusal.kind === "offline") this.#lost.add(formOf(input));
    return answer;
  }

  /** 別のものを開いた。前に送ったものとは比べない。 */
  forget(): void {
    this.#lost.clear();
  }

  #put(
    stage: string,
    target: MappingSummary | null,
    input: MappingInput
  ): Promise<Answer<StoredMapping>> {
    return target === null
      ? this.#api.createMapping(stage, input)
      : this.#api.updateMapping(target.id, target.revision, input);
  }

  /** 返事の無かった新規の保存が、届いていれば返す。 */
  async #created(
    stage: string,
    known: readonly MappingSummary[]
  ): Promise<Answer<StoredMapping | null>> {
    const listed = await this.#api.ownMappings(stage);
    if (!listed.ok) return listed;
    for (const { id } of listed.value) {
      if (known.some((one) => one.id === id)) continue;
      const found = await this.#api.mapping(id);
      if (!found.ok) return found;
      if (this.#mine(found.value)) return found;
    }
    return { ok: true, value: null };
  }

  #mine({ name, mapping }: StoredMapping): boolean {
    return mapping !== null && this.#lost.has(formOf({ name, mapping }));
  }
}
