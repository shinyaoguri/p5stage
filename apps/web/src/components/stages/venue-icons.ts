/** 何に映すかを選ぶ絵 (#1519)。塗った所が、光の当たる所。 */
const svg = (inner: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
export const TARGET_ICONS = {
  flat: svg(
    `<path d="M2 2h20v14H2zM12 22l-7-9M12 22l7-9"/><path class="lit" d="M5 5h14v8H5z"/>`
  ),
  solid: svg(
    `<path d="M12 23l-6-6M12 23l7-10"/><path class="lit" d="M6 8h9v9H6zM6 8l4-4h9l-4 4zM15 8l4-4v9l-4 4z"/>`
  ),
};
