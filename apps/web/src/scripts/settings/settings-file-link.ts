/**
 * 開いている作品の `editor.json` を、どの段として扱うかを決める (#1585 / ADR 1585)。
 *
 * 本人の backstage なら、すべてのスケッチの設定とつなぐ。初めてつなぐ作品に今と違う設定が書いてあれば、
 * 替えるかを 1 度だけ尋ねる。人の backstage を派生しただけで、自分の設定が替わらないようにするため。
 */

import type { SettingKey } from "./definitions";
import type { SettingLayers } from "./setting-layers";

export interface OpenedPlace {
  /** 当ててよい中身か。人の教材から始めた未保存の中身や、凍結した作品では false。 */
  readonly usable: boolean;
  /** セーフモードか。作品だけの設定は当てない。 */
  readonly safe: boolean;
  readonly sketchId: string | null;
  /** backstage という名前か。 */
  readonly named: boolean;
  /** 本人の backstage の作品 ID。無ければ null、まだ聞けていなければ undefined。 */
  readonly backstageId: string | null | undefined;
  /** 設定とつないだ作品 ID。無ければ null、まだ聞けていなければ undefined。 */
  readonly linkedId: string | null | undefined;
}

export interface SettingsFileLinkOptions {
  readonly layers: SettingLayers;
  place(): OpenedPlace;
  /** 違う項目を見せて、替えるかを尋ねる。 */
  ask(keys: readonly SettingKey[]): Promise<boolean>;
  link(sketchId: string): void;
}

/** 役目。`waiting` は、backstage かもしれないがまだ分からない。 */
export function settingsFileRole(
  place: OpenedPlace
): "unused" | "waiting" | "sketch" | "all" {
  if (!place.usable) return "unused";
  const { backstageId, sketchId } = place;
  if (typeof backstageId === "string" ? backstageId !== sketchId : !place.named)
    return place.safe ? "unused" : "sketch";
  if (backstageId === undefined) return "waiting";
  return sketchId !== null && place.linkedId === undefined ? "waiting" : "all";
}

export class SettingsFileLink {
  readonly #options: SettingsFileLinkOptions;
  #asking = false;

  constructor(options: SettingsFileLinkOptions) {
    this.#options = options;
  }

  /** 開いている作品か、その名前か、アカウントの答えが変わったら呼ぶ。 */
  sync(): void {
    if (this.#asking) return;
    const { layers } = this.#options;
    const place = this.#options.place();
    const role = settingsFileRole(place);
    if (role !== "all") {
      layers.setRole(role === "sketch" ? "sketch" : "unused");
      return;
    }
    const { sketchId, linkedId } = place;
    // 自分の未保存の作品に、いま名前を付けた。画面に効いている値を、そのまますべてのスケッチの値にする。
    if (sketchId === null) layers.setRole("all", layers.role === "sketch");
    else if (
      layers.role === "all" ||
      linkedId === sketchId ||
      layers.differences().length === 0
    ) {
      layers.setRole("all");
      this.#options.link(sketchId);
    } else void this.#ask(sketchId);
  }

  async #ask(sketchId: string): Promise<void> {
    const { layers } = this.#options;
    this.#asking = true;
    layers.setRole("unused");
    let take: boolean;
    try {
      take = await this.#options.ask(layers.differences());
    } finally {
      this.#asking = false;
    }
    const place = this.#options.place();
    if (settingsFileRole(place) === "all" && place.sketchId === sketchId) {
      layers.setRole("all", take);
      this.#options.link(sketchId);
    } else this.sync();
  }
}
