/** 面の一覧と調整の境目 (#1448)。引くか矢印キーで高さを変え、ダブルクリックで中身の高さに戻す。 */

const STORAGE_KEY = "p5stage:cast-detail";
/** 一覧と調整のどちらにも残す割合。 */
const MIN = 0.2;
const MAX = 0.7;
/** 矢印キー 1 回で動かす割合。 */
const STEP = 0.05;

/** 覚えた割合。読めない値なら、中身の高さに合わせる。 */
export function readShare(saved: string | null): number | null {
  const share = saved === null ? NaN : Number.parseFloat(saved);
  return Number.isFinite(share) ? clampShare(share) : null;
}

const clampShare = (share: number): number =>
  Math.min(MAX, Math.max(MIN, share));

/** @param detail 境目の下の区画。上と合わせた高さは、親の高さ。 */
export function splitDetail(gap: HTMLElement, detail: HTMLElement): void {
  const box = detail.parentElement!;
  let share: number | null = null;
  try {
    share = readShare(localStorage.getItem(STORAGE_KEY));
  } catch {
    // 読めなければ、中身の高さに合わせる。
  }
  const current = () => detail.clientHeight / (box.clientHeight || 1);
  const show = () => {
    if (share === null) detail.style.removeProperty("--detail");
    else detail.style.setProperty("--detail", `${share * 100}%`);
    gap.setAttribute("aria-valuenow", String(Math.round(current() * 100)));
  };
  const save = () => {
    try {
      if (share === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, String(share));
    } catch {
      // 覚えられなくても、今の高さは変わる。
    }
  };
  const change = (next: number | null) => {
    share = next === null ? null : clampShare(next);
    show();
  };
  gap.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    gap.focus();
    gap.setPointerCapture(event.pointerId);
  });
  gap.addEventListener("pointermove", (event) => {
    if (!gap.hasPointerCapture(event.pointerId)) return;
    const { bottom, height } = box.getBoundingClientRect();
    change((bottom - event.clientY) / height);
  });
  for (const end of ["pointerup", "pointercancel"])
    gap.addEventListener(end, save);
  gap.addEventListener("dblclick", () => {
    change(null);
    save();
  });
  gap.addEventListener("keydown", (event) => {
    const by = { ArrowUp: STEP, ArrowDown: -STEP }[event.key];
    if (by === undefined) return;
    // 配置を動かすキーにしない。
    event.preventDefault();
    event.stopPropagation();
    change(current() + by);
    save();
  });
  new ResizeObserver(show).observe(detail);
  show();
}
