/**
 * 作品を出すときの、スタジオの既定のライセンスの知らせ (#291 / ADR 0044 の決定 6) の描画。
 *
 * スタジオのページの「作品を出す」(`studio-forms.ts`) と、エディタの「スタジオへ出す」
 * (`submit-dialog.ts`、#277) が同じ言葉と同じ操作で知らせるよう、ここに集める。何を
 * 知らせるかの判断は `lib/studios/license.ts` の `studioLicenseAdvice`。
 *
 * 既定に変えるかどうかは作者が選ぶ。「既定に変える」のチェックは外した状態で出す —
 * ライセンスの変更は Gist にも書く、作者の明示の操作にする。
 */

import {
  isLicense,
  licenseOptionLabel,
  licenseShortName,
  type License,
} from "../../lib/sketches/license";
import type { StudioLicenseAdvice } from "../../lib/studios/license";

function paragraph(text: string): HTMLParagraphElement {
  const element = document.createElement("p");
  element.textContent = text;
  return element;
}

/**
 * 知らせの中身。何も言わないときは空。
 *
 * `differs` は「既定に変える」のチェック (`adoptLicense`、外した状態)、`unspecified` は
 * ライセンスの選択 (`chooseLicense`) を含む。選んだ値は `chosenAdviceLicense` で読む。
 */
export function licenseAdviceNodes(advice: StudioLicenseAdvice): HTMLElement[] {
  switch (advice.kind) {
    case "none":
      return [];
    case "matches":
      return [
        paragraph(
          `この作品はスタジオの既定のライセンス (${licenseShortName(advice.studio)}) です。`
        ),
      ];
    case "differs": {
      const label = document.createElement("label");
      label.className = "studio-checkbox";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = "adoptLicense";
      // `append` は Worker の型と重なるので、`appendChild` で足す (上の `instanceof` と同じ事情)。
      label.appendChild(input);
      label.appendChild(
        document.createTextNode(
          `出す前に既定の ${licenseShortName(advice.studio)} に変える`
        )
      );
      return [
        paragraph(
          `この作品は ${licenseShortName(advice.sketch)} です。スタジオの既定のライセンスは ${licenseShortName(advice.studio)} です。変えずに出してもかまいません。`
        ),
        label,
      ];
    }
    case "locked":
      return [
        paragraph(
          advice.sketch === null
            ? `この作品のライセンスは未指定です。派生元の作品の作者が選ぶまで変えられないため、スタジオの既定 (${licenseShortName(advice.studio)}) にはできません。`
            : `この作品は ${licenseShortName(advice.sketch)} です。派生元の作品のライセンスにより、スタジオの既定 (${licenseShortName(advice.studio)}) には変えられません。`
        ),
      ];
    case "unspecified": {
      const label = document.createElement("label");
      const caption = document.createElement("span");
      caption.textContent = "出す前にライセンスを選ぶ";
      const chooser = document.createElement("select");
      chooser.name = "chooseLicense";
      // 共通の入力欄 (field.css、#415)。知らせの行の中で選び直すので詰める
      chooser.className = "field field-dense";
      for (const license of advice.options) {
        chooser.appendChild(
          new Option(
            licenseOptionLabel(license),
            license,
            false,
            license === advice.initial
          )
        );
      }
      chooser.appendChild(new Option("未指定のまま出す", ""));
      label.appendChild(caption);
      label.appendChild(chooser);
      return [
        paragraph(
          `この作品のライセンスは未指定です。スタジオの既定は ${licenseShortName(advice.studio)} です。選ぶと Gist に LICENSE ファイルを書きます (同じ名前のファイルは置き換わります)。`
        ),
        label,
      ];
    }
  }
}

/**
 * 知らせの中で作者が選んだ、出す前に変えるライセンス。変えないなら null。
 *
 * `box` は `licenseAdviceNodes` の結果を入れた器。
 */
export function chosenAdviceLicense(
  box: HTMLElement,
  advice: StudioLicenseAdvice
): License | null {
  if (advice.kind === "differs") {
    const adopt = box.querySelector("input[name='adoptLicense']");
    return adopt instanceof HTMLInputElement && adopt.checked
      ? advice.studio
      : null;
  }
  if (advice.kind === "unspecified") {
    const chooser = box.querySelector("select[name='chooseLicense']");
    const chosen =
      chooser instanceof HTMLSelectElement ? chooser.value : undefined;
    return isLicense(chosen) ? chosen : null;
  }
  return null;
}
