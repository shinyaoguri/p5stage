/** 平らな面に重ねて並べたプロジェクタの絵の、つながり (#1493)。Cast と、ステージの面の数え方が使う。 */
import { Euler, MathUtils, Quaternion, Vector3 } from "three";
import { projected, type SolidDef, type Vec3 } from "../../lib/stages/model";

/** 立体の向き。 */
const turnOf = ({ rot = [0, 0, 0] }: SolidDef) =>
  new Euler(...(rot.map(MathUtils.degToRad) as Vec3), "YXZ");
/**
 * 平らな面に重ねて並べたプロジェクタの絵を、つながったものごとに 1 枚の面にまとめる (#1493)。
 * 重ならないものは、1 台ずつの面のままにする。
 */
export function wallsOf(solids: readonly SolidDef[]) {
  const walls = new Map<string, SolidDef>();
  const groups: SolidDef[][] = [];
  const pictures = solids.filter((s) => s.kind === "display" && projected(s));
  /** `a` の向きで見た `b` の範囲。同じ平面に無ければ null。 */
  const boxOn = (a: SolidDef, b: SolidDef) => {
    const back = new Quaternion().setFromEuler(turnOf(a)).invert();
    const { x, y, z } = new Vector3(...b.pos)
      .sub(new Vector3(...a.pos))
      .applyQuaternion(back);
    const turned = back.angleTo(
      new Quaternion().setFromEuler(turnOf(b)).invert()
    );
    const [w, h] = [b.params.w! / 2, b.params.h! / 2];
    return Math.abs(z) < 1e-6 && turned < 1e-6
      ? { left: x - w, right: x + w, low: y - h, high: y + h }
      : null;
  };
  const lapped = (a: SolidDef, b: SolidDef) => {
    const [me, it] = [boxOn(a, a), boxOn(a, b)];
    return (
      !!me &&
      !!it &&
      Math.min(me.right, it.right) - Math.max(me.left, it.left) > 1e-6 &&
      Math.min(me.high, it.high) - Math.max(me.low, it.low) > 1e-6
    );
  };
  for (const s of pictures) {
    const near = groups.filter((group) => group.some((o) => lapped(o, s)));
    for (const group of near) groups.splice(groups.indexOf(group), 1);
    groups.push([...near.flat(), s]);
  }
  for (const group of groups) {
    if (group.length < 2) continue;
    // 面の識別子は、先に置いた台のもの。1 台だけで置いた作品が、重ねた後も残る。
    const first = pictures.find((s) => group.includes(s))!;
    const boxes = group.map((s) => boxOn(first, s)!);
    const [left, right, low, high] = [
      Math.min(...boxes.map((b) => b.left)),
      Math.max(...boxes.map((b) => b.right)),
      Math.min(...boxes.map((b) => b.low)),
      Math.max(...boxes.map((b) => b.high)),
    ];
    const wall: SolidDef = {
      ...first,
      params: { w: right - left, h: high - low },
      pos: new Vector3((left + right) / 2, (low + high) / 2, 0)
        .applyEuler(turnOf(first))
        .add(new Vector3(...first.pos))
        .toArray(),
    };
    for (const s of group) walls.set(s.code, wall);
  }
  return walls;
}
