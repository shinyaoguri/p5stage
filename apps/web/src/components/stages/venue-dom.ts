/** 会場から作る画面の、欄とボタンの部品 (#1449)。 */

export function el<T extends Node = HTMLElement>(
  tag: string,
  props: Partial<NoInfer<T>> & { className?: string; role?: string },
  ...children: (Node | string)[]
): T {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children)
    node.appendChild(
      typeof child === "string" ? document.createTextNode(child) : child
    );
  return node as Node as T;
}

/** 数字の欄。何も入れていないときは、value を null にして空のままにする。 */
export function numberField(
  key: string,
  label: string,
  value: number | null,
  { min, max, step }: { min: number; max: number; step: number },
  disabled = false
) {
  const digits = Math.max(0, Math.ceil(-Math.log10(step)));
  const input = el<HTMLInputElement>("input", {
    type: "number",
    className: "field field-dense",
    min: String(min),
    max: String(max),
    step: String(step),
    value:
      value === null
        ? ""
        : String(Number((Math.round(value / step) * step).toFixed(digits))),
    disabled,
    autocomplete: "off",
  });
  input.dataset.k = key;
  return el("label", {}, label, input);
}
export const group = (title: string, ...rows: Node[]) =>
  el("fieldset", {}, el("legend", {}, title), ...rows);
export const row = (...cells: Node[]) =>
  el("div", { className: "row" }, ...cells);
export function button(label: string, key: string) {
  const node = el<HTMLButtonElement>("button", {
    type: "button",
    className: "button button-dense",
    textContent: label,
  });
  node.dataset.do = key;
  return node;
}
/** 範囲の中の数字。外れたら null。 */
export function numberOf(input: HTMLInputElement): number | null {
  const n = input.valueAsNumber;
  return Number.isFinite(n) && n >= Number(input.min) && n <= Number(input.max)
    ? n
    : null;
}
