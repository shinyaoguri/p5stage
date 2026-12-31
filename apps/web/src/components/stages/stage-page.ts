/** ステージのページの模型 (#1629)。回せる 3D を出し、出せなければ略図にする。 */
import type { StageScene } from "../../lib/stages/model";
import { stageCardMessages, stagePageMessages } from "../../lib/i18n/stages";
import { pageLocale } from "../../scripts/ui/page-locale";
import type { StageAngle } from "./stage-view";

const locale = pageLocale();
const t = stagePageMessages(locale);

export async function openStage(root: HTMLElement): Promise<void> {
  const canvas = root.querySelector<HTMLCanvasElement>("[data-stage-diagram]")!;
  const notice = root.querySelector<HTMLElement>("[data-notice]")!;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-angle]")];
  const { stage, scene: saved } = root.dataset;
  const scene = JSON.parse(saved!) as StageScene;
  if (scene.solids.some((s) => s.hash)) notice.textContent = t.loadingModels;
  try {
    const [{ loadVenue }, { mountStageView }] = await Promise.all([
      import("./venue-mesh"),
      import("./stage-view"),
    ]);
    const venue = await loadVenue(scene, async (hash) => {
      const response = await fetch(`/api/stages/${stage}/${hash}`, {
        redirect: "error",
      });
      if (!response.ok) throw new Error(String(response.status));
      return new Uint8Array(await response.arrayBuffer());
    });
    const show = (angle: StageAngle | null) => {
      for (const button of buttons)
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.angle === angle)
        );
      canvas.dataset.view = angle ?? "free";
    };
    const view = mountStageView(canvas, venue, scene, show);
    for (const button of buttons)
      button.addEventListener("click", () =>
        view.look(button.dataset.angle as StageAngle)
      );
    const samples = root.querySelector(
      "[data-sample]"
    ) as unknown as HTMLSelectElement;
    samples.addEventListener("change", () => {
      view.play(samples.value);
      canvas.dataset.picture = samples.value;
    });
    samples.hidden = false;
    show("all");
    canvas.tabIndex = 0;
    canvas.setAttribute("role", "application");
    canvas.setAttribute(
      "aria-label",
      t.turnable(canvas.getAttribute("aria-label")!)
    );
    canvas.dataset.turnable = "";
    root.querySelector("[data-face-count]")!.textContent = stageCardMessages(
      locale
    ).faces(venue.surfaces.size);
    notice.textContent = "";
    canvas.dataset.ready = "true";
  } catch {
    // WebGL を使えない端末と、読めない GLB。3D の描画に使った canvas には略図を描けないので、取り替える。
    canvas.replaceWith(canvas.cloneNode());
    const { diagram } = await import("./diagram");
    await diagram(root);
  }
}
