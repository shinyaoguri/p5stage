/** 実際の会場から作る手順の案内 (ADR 1144)。できた数だけを見て、次にすることを 1 つ示す。 */
import { stageGuideMessages } from "../../lib/i18n/stage-guide";
import { pageLocale } from "../../scripts/ui/page-locale";
import { add, text } from "./distances";

const t = stageGuideMessages(pageLocale());

export const STEPS = ["outputs", "points", "solids", "match", "check"] as const;
export type Step = (typeof STEPS)[number];
export interface Progress {
  outputs: number;
  points: number;
  solids: number;
  projectors: number;
  /** まだ実物に合わせていないプロジェクタの数。 */
  rough: number;
}

export function nextStep(p: Progress): Step {
  if (!p.outputs) return "outputs";
  // 位置が分かっている会場では、基準点なしで先へ進める。
  if (!p.points && !p.solids) return "points";
  if (!p.solids) return "solids";
  return p.rough ? "match" : "check";
}

export function mountGuide(host: HTMLElement, run: (step: Step) => void) {
  const list = document.createElement("ol");
  const rows = STEPS.map((step) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "se-row";
    button.dataset.step = step;
    const state = text("small", "");
    add(button, text("span", t[step], "se-nm"), state);
    const note = text("p", t[`${step}Note`], "se-muted");
    add(item, button, note);
    add(list, item);
    return { step, button, state, note };
  });
  add(host, text("summary", t.title), list);
  host.addEventListener("click", (e) => {
    const step = (e.target as HTMLElement).closest<HTMLElement>("[data-step]")
      ?.dataset.step;
    if (step) run(step as Step);
  });
  return {
    render(p: Progress) {
      const next = nextStep(p);
      const states: Record<Step, string> = {
        outputs: t.count(p.outputs),
        points: t.count(p.points),
        solids: t.count(p.solids),
        match: t.matched(p.projectors - p.rough, p.projectors),
        check: "",
      };
      for (const { step, button, state, note } of rows) {
        const current = step === next;
        if (current) button.setAttribute("aria-current", "step");
        else button.removeAttribute("aria-current");
        note.hidden = !current;
        state.textContent = states[step];
        if (step === "match") button.disabled = !p.projectors || !p.solids;
        if (step === "check") button.disabled = p.projectors === p.rough;
      }
    },
  };
}
