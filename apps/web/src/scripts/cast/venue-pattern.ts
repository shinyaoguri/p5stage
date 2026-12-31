/**
 * 作品を映すまで、会場の絵に出すサンプルの映像 (#1630・#1633 / ADR 1629)。操作画面だけに描き、出力窓には送らない。
 * 絵はステージのページと同じ。視点は会場の絵のものを使う。
 */
import type { Size } from "@p5stage/shared";

import type { StageModel } from "../../components/stages/stage-model";
import type { Optics } from "../../lib/stages/calibrate";
import type { StageScene } from "../../lib/stages/model";
import type { Venue } from "../../lib/stages/venue-view";

/** 描く奥行きの、模型の大きさに対する倍率。 */
const DEEP = 60;

export class VenuePattern {
  readonly #container: HTMLElement;
  #canvas: HTMLCanvasElement | null = null;
  #model: StageModel | null = null;
  #venue: Venue | null = null;
  #camera: Optics | null = null;
  readonly #picker: HTMLSelectElement;

  constructor(container: HTMLElement, picker: HTMLSelectElement) {
    this.#container = container;
    this.#picker = picker;
    picker.addEventListener("change", () => this.#play());
  }

  #play(): void {
    this.#model?.play(this.#picker.value);
    if (this.#canvas) this.#canvas.dataset.picture = this.#picker.value;
  }

  show(venue: Venue, solids: StageScene["solids"], camera: Optics): void {
    this.#camera = camera;
    if (this.#venue !== venue) {
      this.hide();
      this.#venue = venue;
      this.#camera = camera;
      void this.#build(venue, solids);
    }
    this.#draw(camera);
  }

  hide(): void {
    this.#model?.dispose();
    this.#canvas?.remove();
    this.#picker.hidden = true;
    this.#model = this.#canvas = this.#venue = this.#camera = null;
  }

  #draw({ width, height }: Size): void {
    this.#model?.fit(width, height);
    this.#model?.draw();
  }

  async #build(venue: Venue, solids: StageScene["solids"]): Promise<void> {
    const [{ buildStageModel }, { lensCamera }] = await Promise.all([
      import("../../components/stages/stage-model"),
      import("../../components/stages/light-map"),
    ]);
    // 読む間に、作品を映し始めたか、別の模型になった。
    if (this.#venue !== venue || this.#camera === null) return;
    const canvas = document.createElement("canvas");
    canvas.className = "venue-pattern";
    canvas.dataset.part = "venue-pattern";
    canvas.setAttribute("aria-hidden", "true");
    this.#container.appendChild(canvas);
    this.#canvas = canvas;
    try {
      const model = buildStageModel(
        canvas,
        venue,
        solids,
        () => lensCamera(this.#camera!, model.whole * DEEP),
        // 手前に吊った機器が、面の番号を隠さないようにする。
        false
      );
      this.#model = model;
      this.#picker.hidden = false;
      this.#play();
      this.#draw(this.#camera);
    } catch {
      // WebGL を使えなければ、今までどおり何も出さない。
      canvas.remove();
    }
  }
}
