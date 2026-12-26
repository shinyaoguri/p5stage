/**
 * トップのヒーローの立体のロゴを、いつ読み込み、いつ動かすか (#1221 / ADR 1221)。
 *
 * - **ページの読み込みが終わり、面が見えてから three.js を読む。** 入口のページの表示を待たせない
 * - 読み込むまで、また描けない環境では、HTML にある平らなロゴ (`LogoMark.astro`) がそのまま見える
 * - **見えている間だけ動かす。** 画面の外では組み替えも描画も止める
 * - 自動で動くので、止めるボタンを添える。動きを減らす設定と、GPU で描けない環境では止めた状態から始め、
 *   見る人がボタンで動かせる
 *
 * 器の `data-state` に状態を書く (CSS と E2E が読む)。
 *
 * - 属性なし … 読み込む前。平らなロゴが見えている
 * - `playing` … 組み替わり続けている
 * - `stopped` … ボタンか設定で止めている (回すことはできる)
 * - `paused` … 画面の外に出たので止めた
 * - `failed` … 描けないので、平らなロゴのままにした
 */

import { THEME_CHANGE_EVENT } from "../../lib/theme";
import { homeMessages } from "../../lib/i18n/home";
import { pageLocale } from "../ui/page-locale";
import { prefersReducedMotion } from "../ui/reduced-motion";

export interface LogoParts {
  /** 立体を描く器。 */
  readonly stage: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  /** 回し方の案内と、止めるボタンの行。立体が出てから見せる。 */
  readonly controls: HTMLElement;
  readonly toggle: HTMLButtonElement;
}

/** CPU で描く描画器の名前 (Chrome の SwiftShader、Linux の llvmpipe、Windows の Basic Render)。 */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|software|basic render/i;

/**
 * GPU で描けるか。CPU で描く環境では重いので、自動では動かさない。
 *
 * `failIfMajorPerformanceCaveat` だけでは足りない。Chrome は SwiftShader で描くときも文脈を返すことが
 * あるので、描画器の名前も見る。
 */
function drawsOnGpu(): boolean {
  const context = document
    .createElement("canvas")
    .getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  if (context === null) return false;
  const info = context.getExtension("WEBGL_debug_renderer_info");
  const renderer = String(
    context.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? context.RENDERER)
  );
  context.getExtension("WEBGL_lose_context")?.loseContext();
  return !SOFTWARE_RENDERER.test(renderer);
}

export function startLogo(parts: LogoParts): void {
  const { stage, canvas, controls, toggle } = parts;
  const t = homeMessages(pageLocale());

  const load = async (): Promise<void> => {
    const { createLogoStage } = await import("./logo-stage");
    const fail = (): void => {
      stage.dataset.state = "failed";
      controls.hidden = true;
    };
    const readColors = () => {
      const tokens = getComputedStyle(stage);
      const read = (name: string) => tokens.getPropertyValue(name).trim();
      return {
        ink: read("--ink"),
        paper: read("--paper"),
        accent: read("--accent"),
      };
    };
    const logo = createLogoStage(canvas, {
      readColors,
      instant: prefersReducedMotion,
      onForm: (form, cubes) => {
        stage.dataset.form = String(form.seed);
        stage.dataset.cubes = String(cubes);
      },
      onLost: fail,
    });

    let playing = !prefersReducedMotion() && drawsOnGpu();
    let visible = true;
    const show = (): void => {
      if (stage.dataset.state === "failed") return;
      stage.dataset.state = !visible
        ? "paused"
        : playing
          ? "playing"
          : "stopped";
      toggle.textContent = playing ? t.logoStop : t.logoPlay;
    };
    // 出てすぐ組み替えず、最初の形をひと呼吸見せてから動かす
    logo.setPlaying(playing);
    logo.setVisible(true);
    show();
    controls.hidden = false;

    toggle.addEventListener("click", () => {
      playing = !playing;
      logo.setPlaying(playing);
      show();
    });
    window.addEventListener(THEME_CHANGE_EVENT, () => {
      logo.refreshColors();
    });
    new IntersectionObserver((entries) => {
      // 溜まった通知のうち、最後のものが今の状態
      const latest = entries[entries.length - 1];
      if (latest === undefined || latest.isIntersecting === visible) return;
      visible = latest.isIntersecting;
      logo.setVisible(visible);
      show();
    }).observe(stage);
  };

  const watch = (): void => {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      load().catch(() => {
        // 読み込めない・描けないときは、平らなロゴのままにする
        stage.dataset.state = "failed";
      });
    });
    observer.observe(stage);
  };

  if (document.readyState === "complete") watch();
  else window.addEventListener("load", watch, { once: true });
}
