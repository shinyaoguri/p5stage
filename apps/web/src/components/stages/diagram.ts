// 保存した配置の正投影。各札に WebGL コンテキストを作らず、映る所は点で調べて塗る (#1630)。
import { Euler, MathUtils, Vector3 } from "three";
import { stageCardMessages, stagePageMessages } from "../../lib/i18n/stages";
import {
  outputsOf,
  projected,
  projectorCode,
  single,
  type StageScene,
  type Vec3,
} from "../../lib/stages/model";
import { THEME_CHANGE_EVENT } from "../../lib/theme";
import { pageLocale } from "../../scripts/ui/page-locale";
import { litTiles, type LitTile } from "./lit-tiles";
import { outputTone, tileTone } from "./output-tone";
import { wallsOf } from "./projected-walls";
import { normalOf, polygons } from "./shapes";
import type { Surface } from "./mesh";
import { buildVenue } from "./venue-mesh";

const card = stageCardMessages(pageLocale());

interface Face {
  points: Vector3[];
  room: boolean;
  floor: boolean;
  /** Cast での投影面の識別子。 */
  surface: string;
  /** プロジェクタが平らな面に映した絵なら、その機器の識別子。 */
  light: string | null;
}

function rotation([x, y, z]: Vec3) {
  return new Euler(
    MathUtils.degToRad(x),
    MathUtils.degToRad(y),
    MathUtils.degToRad(z),
    "YXZ"
  );
}

const t = stagePageMessages(pageLocale());

export async function diagram(root: HTMLElement) {
  const canvas = root.querySelector<HTMLCanvasElement>("[data-stage-diagram]")!;
  const context = canvas.getContext("2d");
  if (!context) return;
  const scene = JSON.parse(root.dataset.scene!) as StageScene;
  const notice = root.querySelector<HTMLElement>("[data-notice]");
  const tally = root.querySelector<HTMLElement>("[data-face-count]")!;
  const buttons = root.querySelectorAll<HTMLButtonElement>("[data-angle]");
  const faces: Face[] = [];
  const missing = scene.solids.filter((s) => s.hash);
  let count = 0;
  function add(
    s: StageScene["solids"][number],
    points: Vector3[],
    surface: string
  ) {
    const offset = new Vector3(...s.pos);
    const angles = rotation(s.rot ?? [0, 0, 0]);
    faces.push({
      room: !!s.room,
      floor: !!s.floorTone,
      surface,
      light: s.pixels && projected(s) ? s.code : null,
      points: points.map((p) =>
        p
          .clone()
          .multiplyScalar(s.params.scale ?? 1)
          .applyEuler(angles)
          .add(offset)
      ),
    });
  }
  // 重ねて並べた絵は、Cast と同じく、まとめて 1 面と数える (#1521)。
  const walls = wallsOf(scene.solids);
  for (const s of scene.solids) {
    if (s.hash) continue;
    const wall = walls.get(s.code) ?? s;
    const joined = wall.code !== s.code;
    for (const [key, points] of polygons(s)) {
      add(s, points, wall.code + (single(s.kind) ? "" : key));
      if (!joined) count++;
    }
  }
  const order = outputsOf(scene).map(({ code }) => code);
  const toneOf = (code: string) => outputTone(order.indexOf(code));
  const tiles = litTiles(buildVenue(scene, new Map()));
  function draw(view = "all") {
    const ctx = context!;
    const normal =
      view === "top"
        ? new Vector3(0, 1, 0)
        : view === "audience"
          ? new Vector3(
              scene.seat[0] + 0.3,
              0.45,
              scene.seat[2] + 2.2
            ).normalize()
          : new Vector3(5, 4, 9).normalize();
    if (!normal.lengthSq()) normal.z = 1;
    const right = new Vector3(
      0,
      Math.abs(normal.y) > 0.999 ? 0 : 1,
      Math.abs(normal.y) > 0.999 ? -1 : 0
    )
      .cross(normal)
      .normalize();
    const up = normal.clone().cross(right);
    const project = (p: Vector3) =>
      new Vector3(p.dot(right), -p.dot(up), p.dot(normal));
    const patches = faces
      .map((face) => {
        const points = face.points.map(project);
        return {
          ...face,
          points,
          z: points.reduce((n, p) => n + p.z, 0) / points.length,
        };
      })
      .sort((a, b) => Number(b.room) - Number(a.room) || a.z - b.z);
    const lamps = scene.projectors.map((p) => {
      const from = new Vector3(...p.pos);
      const to = new Vector3(...p.target);
      if (p.rot)
        to.set(0, 0, -1)
          .applyEuler(rotation(p.rot))
          .multiplyScalar(3)
          .add(from);
      return [project(from), project(to)] as const;
    });
    const badges = [
      ...lamps.map(([p], i) => ({
        p,
        code: projectorCode(scene.projectors[i]!, i),
      })),
      ...scene.solids
        .filter((s) => s.pixels)
        .map(({ code, pos }) => ({ p: project(new Vector3(...pos)), code })),
    ];
    const marks = missing.map((s) => project(new Vector3(...s.pos)));
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of [
      ...patches.flatMap((f) => f.points),
      ...lamps.flat(),
      ...marks,
    ]) {
      lo.min(p);
      hi.max(p);
    }
    const { width, height } = canvas;
    const scale = Math.min(
      (width - 112) / Math.max(0.01, hi.x - lo.x),
      (height - 112) / Math.max(0.01, hi.y - lo.y)
    );
    const x = (p: Vector3) => width / 2 + (p.x - (lo.x + hi.x) / 2) * scale;
    const y = (p: Vector3) => height / 2 + (p.y - (lo.y + hi.y) / 2) * scale;
    const style = getComputedStyle(canvas);
    const color = (key: string) => style.getPropertyValue("--" + key).trim();
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = "round";
    const outline = (points: Vector3[]) => {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(x(p), y(p));
      ctx.closePath();
    };
    /** 面の輪郭の中に、映っているますを塗る。 */
    const paint = (points: Vector3[], lit: LitTile[]) => {
      ctx.save();
      outline(points);
      ctx.clip();
      for (const { points: corners, output, bright } of lit) {
        outline(corners.map(project));
        ctx.fillStyle = tileTone(output, bright);
        ctx.fill();
      }
      ctx.restore();
    };
    for (const { points, room, floor, surface } of patches) {
      const n = normalOf(points);
      if (Math.abs(n.z) < 0.00001) continue;
      // 手前の壁や天井を裏から見るときは、室内を隠さないよう輪郭だけにする。
      const behind = room && n.z > 0;
      outline(points);
      ctx.fillStyle = color(floor ? "bg" : "surface");
      if (!behind) ctx.fill();
      if (!floor && !behind) {
        ctx.fillStyle = color("fg");
        ctx.globalAlpha = room
          ? 0.12
          : 0.33 + Math.abs(n.y) * 0.34 + Math.abs(n.z) * 0.22;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      const lit = tiles.get(surface);
      // 表を向けている面だけ。
      if (lit && n.z < 0) paint(points, lit);
      outline(points);
      ctx.lineWidth = 2;
      ctx.strokeStyle = color("muted");
      ctx.stroke();
    }
    ctx.font = "600 30px " + color("code-font-family");
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillStyle = color("fg");
    for (const p of marks) ctx.fillText("GLB", x(p), y(p));
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    for (const [i, [a, b]] of lamps.entries()) {
      ctx.strokeStyle = toneOf(projectorCode(scene.projectors[i]!, i));
      ctx.beginPath();
      ctx.moveTo(x(a), y(a));
      ctx.lineTo(x(b), y(b));
      ctx.stroke();
    }
    // 映った絵は、光と同じ点線で囲む。重ねた所が、両方の枠で見える。
    for (const { points, light } of patches) {
      if (light === null) continue;
      ctx.strokeStyle = toneOf(light);
      outline(points);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const { p, code } of badges) {
      ctx.fillStyle = toneOf(code);
      ctx.beginPath();
      ctx.arc(x(p), y(p), 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color("ink");
      ctx.fillText(String(order.indexOf(code) + 1), x(p), y(p));
    }
    tally.textContent = missing.length
      ? card.missingModels(missing.length)
      : card.faces(count);
    for (const b of buttons)
      b.setAttribute("aria-pressed", String(b.dataset.angle === view));
    canvas.dataset.view = view;
    canvas.dataset.ready = "true";
  }
  for (const b of buttons)
    b.addEventListener("click", () => draw(b.dataset.angle));
  draw();
  window.addEventListener(THEME_CHANGE_EVENT, () => draw(canvas.dataset.view));
  if (!notice || !missing.length) return;
  notice.textContent = t.loadingModels;
  try {
    const { readModel, groupFaces } = await import("./mesh");
    const models = new Map<string, Surface[]>();
    // 巨大な模型や複製の多い配置では略図を位置表示にとどめる。
    let remaining = 30000;
    for (const s of [...missing]) {
      const hash = s.hash!;
      let surfaces = models.get(hash);
      if (!surfaces) {
        const response = await fetch(
          "/api/stages/" + root.dataset.stage + "/" + hash,
          { redirect: "error" }
        );
        if (!response.ok) throw new Error();
        surfaces = (
          await readModel(new Uint8Array(await response.arrayBuffer()))
        ).faces;
        models.set(hash, surfaces);
      }
      const parts = groupFaces(surfaces, s.groups);
      remaining -= parts.reduce((n, f) => n + f.points.length / 3, 0);
      if (remaining < 0) break;
      for (const f of parts)
        for (let i = 0; i < f.points.length; i += 3)
          add(s, f.points.slice(i, i + 3), "");
      count += parts.length;
      missing.shift();
    }
    notice.textContent = missing.length ? t.largeModels : "";
  } catch {
    notice.textContent = t.failedModels;
  }
  draw(canvas.dataset.view);
}
