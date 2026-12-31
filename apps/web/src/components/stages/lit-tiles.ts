/** 略図の面に塗る、テストパターンのます (#1630 / ADR 1629)。WebGL を使わずに、映る所を点で調べる。 */
import { Vector3 } from "three";
import type { Vec3 } from "../../lib/stages/model";
import type { Venue } from "../../lib/stages/venue-view";
import { lensCameras, lightTest } from "./lit-spots";
import { ballOf, cellOf, screensOn, wholeOf } from "./output-pattern";

export interface LitTile {
  /** 四隅。 */
  points: Vector3[];
  /** 出力の並びの番号。 */
  output: number;
  bright: boolean;
}

/** ます 1 つを縦横に割る数。光の端のぎざぎざを目立たせない。 */
const FINE = 3;
/** 1 つの面の、縦横のますの数の上限。 */
const MOST = 40;

const vec = (v: Vec3) => new Vector3(...v);

/** 投影面の識別子ごとの、映っている小さなます。面の輪郭からは、はみ出すことがある。 */
export function litTiles(venue: Venue): Map<string, LitTile[]> {
  const { surfaces, outputs } = venue;
  const whole = wholeOf(ballOf(venue));
  const cameras = lensCameras(venue);
  const reaches = lightTest(venue);
  const tiles = new Map<string, LitTile[]>();
  for (const [code, face] of surfaces) {
    const [center, right, down] = [
      vec(face.center),
      vec(face.right),
      vec(face.down),
    ];
    const front = down.clone().cross(right);
    const screens = screensOn(venue, code, face);
    const screened = screens.some(Boolean);
    const cell = Math.max(
      cellOf(face, whole),
      Math.max(face.width, face.height) / MOST
    );
    const step = cell / FINE;
    const at = (x: number, y: number) =>
      center.clone().addScaledVector(right, x).addScaledVector(down, y);
    const [across, tall] = [face.width, face.height].map((n) =>
      Math.ceil(n / 2 / step)
    ) as [number, number];
    const lit: LitTile[] = [];
    for (let j = -tall; j < tall; j += 1)
      for (let i = -across; i < across; i += 1) {
        const [x, y] = [(i + 0.5) * step, (j + 0.5) * step];
        const middle = at(x, y);
        const found = outputs.flatMap((_, output) => {
          const screen = screens[output];
          const camera = cameras.get(output);
          const on = screened
            ? screen &&
              x > screen.x &&
              x < screen.z &&
              y > screen.y &&
              y < screen.w
            : camera && reaches(camera, middle, front);
          return on ? [output] : [];
        });
        if (found.length === 0) continue;
        const count = Math.floor(i / FINE) + Math.floor(j / FINE);
        const turn = ((count % found.length) + found.length) % found.length;
        lit.push({
          points: [
            at(i * step, j * step),
            at((i + 1) * step, j * step),
            at((i + 1) * step, (j + 1) * step),
            at(i * step, (j + 1) * step),
          ],
          output: found[turn]!,
          bright: Math.floor(count / found.length) % 2 !== 0,
        });
      }
    if (lit.length > 0) tiles.set(code, lit);
  }
  return tiles;
}
