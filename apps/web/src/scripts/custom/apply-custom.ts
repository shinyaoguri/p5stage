/**
 * 本人の CSS とスクリプトをこのページに当てる (#491 / ADR 0073 決定 2・ADR 0075 の追記)。
 */

/**
 * CSS を当てる。ページのどのスタイルシートより後に効くので、同じ強さの指定なら本人の CSS が勝つ
 * (Monaco が後から差し込む `<style>` にも負けない)。書きかけの壊れた行は、ブラウザが読み飛ばす。
 */
export class CustomStyle {
  // 分けて持つ。全体の側に閉じ忘れがあっても、個別の側まで巻き込まない。
  readonly #backstage = new CSSStyleSheet();
  readonly #open = new CSSStyleSheet();

  constructor() {
    document.adoptedStyleSheets.push(this.#backstage, this.#open);
  }

  /** 全体の分と、開いている作品の分。後者が勝つ。 */
  set(backstage: string, open: string): void {
    this.#backstage.replaceSync(backstage);
    this.#open.replaceSync(open);
  }
}

/**
 * スクリプトを動かす。1 度動かしたものは取り消せないので、直した分は読み込み直してから効く。
 *
 * モジュールとして読むので、名前がページのスクリプトとぶつからない。`/edit` の CSP が `blob:` を
 * 許しているときだけ動く。
 *
 * `p5stage` という名前で、いまのエディタを渡す。形は約束せず、予告なく変える (ADR 0073)。
 */
export function runCustomScript(source: string, p5stage: object): void {
  if (source.trim() === "") return;
  Object.assign(window, { p5stage });
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" })
  );
  const script = document.createElement("script");
  script.type = "module";
  script.src = url;
  const release = () => URL.revokeObjectURL(url);
  script.addEventListener("load", release);
  script.addEventListener("error", release);
  document.body.appendChild(script);
}
