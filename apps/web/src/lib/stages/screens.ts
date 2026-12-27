/** つないだ画面の一覧。Chrome 系のブラウザだけが、許可を得て答える (#1449)。 */

export interface ConnectedScreen {
  label: string;
  pixels: [number, number];
}
interface Detailed {
  label: string;
  width: number;
  height: number;
  left: number;
  top: number;
  devicePixelRatio: number;
}
interface Details {
  screens: Detailed[];
  currentScreen: Detailed;
}
type Asking = { getScreenDetails?: () => Promise<Details> };

export const canListScreens = () =>
  typeof (window as Asking).getScreenDetails === "function";

/** この窓のある画面を除き、左から並べる。許可されなければ null。 */
export async function connectedScreens(): Promise<ConnectedScreen[] | null> {
  let details: Details;
  try {
    details = await (window as Asking).getScreenDetails!();
  } catch {
    return null;
  }
  return details.screens
    .filter((s) => s !== details.currentScreen)
    .sort((a, b) => a.left - b.left || a.top - b.top)
    .map(({ label, width, height, devicePixelRatio: ratio }) => ({
      label,
      // OS の拡大縮小を戻し、実際に描く画素の数にする。
      pixels: [Math.round(width * ratio), Math.round(height * ratio)],
    }));
}
