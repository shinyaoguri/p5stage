/**
 * 埋め込む親のオリジンを、配信時に Worker が埋め込んだ `<meta>` から取り出す (ADR 0007)。
 * ランナーでは本体、cast の使い捨てのオリジンでは cast の画面 (#673)。
 */

const PARENT_ORIGIN_META = "p5stage-web-origin";
/** preview Worker が配信時に実値へ置き換えるプレースホルダ。 */
const PARENT_ORIGIN_PLACEHOLDER = "__P5STAGE_WEB_ORIGIN__";

/** 置換されていなければ構成ミスなので動かさない。 */
export function readParentOrigin(): string {
  const meta = document.querySelector<HTMLMetaElement>(
    `meta[name="${PARENT_ORIGIN_META}"]`
  );
  const value = meta?.content.trim() ?? "";
  if (value === "" || value === PARENT_ORIGIN_PLACEHOLDER) {
    throw new Error(
      "本体オリジンが埋め込まれていません (preview Worker を通さずに開いています)"
    );
  }
  return new URL(value).origin;
}
