import { isSha256Hex, type Localized } from "@p5stage/shared";
import {
  isVisibility,
  TITLE_MAX_LENGTH,
  type Visibility,
} from "../sketches/sketch";
import { fits, ROOM_MAX, ROOM_MIN, roomSides, type RoomSide } from "./room";
import { validOutline, type Vec2 } from "./outline";

/** 出力 (プロジェクタとディスプレイ) の数。 */
export const MAX_OUTPUTS = 16;
export const MODEL_BYTES = 20 * 1024 * 1024;
export const MAX_SOLIDS = 128;
export const MAX_POINTS = 128;
export const SCENE_BYTES = 256 * 1024;
export type Vec3 = [number, number, number];
export type SolidKind =
  | "box"
  | "prism"
  | "ico"
  | "plane"
  | "outline"
  | "column"
  | "glb"
  /** 自分で映像を出す長方形の面。1 台が出力 1 つにあたる (ADR 1149)。 */
  | "display";
export interface SolidDef {
  code: string;
  name: string;
  kind: SolidKind;
  params: Record<string, number>;
  pos: Vec3;
  rot?: Vec3;
  room?: boolean;
  floorTone?: boolean;
  /**
   * 面の輪郭 (ADR 1364)。outline は表から見た右と上、column は真上から見た右と奥への位置を、
   * 左回りに並べる。
   */
  outline?: Vec2[];
  hash?: string;
  groups?: number[][];
  /** ディスプレイに送る映像の幅と高さ (px)。 */
  pixels?: [number, number];
}
/** 面が 1 つだけの立体。面は立体と同じ識別子で呼ぶ。 */
export const single = (kind: SolidKind) =>
  kind === "plane" || kind === "outline" || kind === "display";
export interface ProjectorDef {
  /** 無いのは識別子を持たない前の形。並び順から決める ({@link projectorCode})。 */
  code?: string;
  pos: Vec3;
  target: Vec3;
  width: number;
  height: number;
  throwRatio: number;
  shiftV?: number;
  mount: string;
  rot?: Vec3;
  /** 実物に合わせる前の、仮の位置とレンズか (ADR 1144)。 */
  rough?: boolean;
}
/** 面の実体は solids に置き、faces はその識別子を指す (ADR 1124)。 */
export interface RoomDef {
  code: string;
  w: number;
  d: number;
  h: number;
  /** 左奥の床の隅。寸法を変えても動かさない。 */
  pos: Vec3;
  faces: Partial<Record<RoomSide, string>>;
}
/** 現地で測る目印。投影面にも光を遮る物にもならない (ADR 1130)。 */
export interface PointDef {
  code: string;
  name: string;
  pos: Vec3;
}
export interface StageScene {
  solids: SolidDef[];
  /** 無いのは部屋の寸法を持たない前の形。withRooms で読む。 */
  rooms?: RoomDef[];
  projectors: ProjectorDef[];
  /** 無いのは基準点を持たない前の形。0 個と同じに扱う。 */
  points?: PointDef[];
  seat: Vec3;
}
/** 映像を送る先 1 つ。 */
export interface StageOutput {
  /** 並びが変わっても同じ機器を指す識別子。 */
  code: string;
  name: string;
  width: number;
  height: number;
}
export interface StageInput {
  name: string;
  visibility: Visibility;
  scene: StageScene;
}
export interface Stage extends StageInput {
  id: string;
  owner: string;
  ownerId: number;
  revision: number;
  version: number;
  shapeVersion: number;
  /** 中身を開くのに要る機能 (#1237)。印が無ければ null。 */
  requiredFeature: string | null;
}
/** API は日本語の文と符号を返す。編集画面は `text` からページの言語を選ぶ。 */
export class StageError extends Error {
  readonly text: Localized;
  constructor(text: Localized) {
    super(text.ja);
    this.text = text;
  }
}
function check(
  ok: unknown,
  text: Localized = {
    ja: "模型の値が不正です",
    en: "The model has an invalid value",
  }
): asserts ok {
  if (!ok) throw new StageError(text);
}
function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function label(value: unknown) {
  check(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= TITLE_MAX_LENGTH,
    {
      ja: "名前を1〜100文字で入力してください",
      en: "Enter a name of 1–100 characters",
    }
  );
  return value.trim();
}
function finite(n: unknown, min = -10000, max = 10000) {
  check(typeof n === "number" && Number.isFinite(n) && n >= min && n <= max);
  return n;
}
function vec(value: unknown): Vec3 {
  check(Array.isArray(value) && value.length === 3);
  return [finite(value[0]), finite(value[1]), finite(value[2])];
}
function pixels(n: unknown) {
  check(Number.isInteger(n), {
    ja: "解像度は整数で指定してください",
    en: "Resolution must be a whole number",
  });
  return finite(n, 1, 8192);
}
function solid(value: unknown): SolidDef {
  const s = record(value);
  const kind = s.kind;
  check(
    kind === "box" ||
      kind === "prism" ||
      kind === "plane" ||
      kind === "ico" ||
      kind === "outline" ||
      kind === "column" ||
      kind === "glb" ||
      kind === "display"
  );
  const keys = {
    box: ["w", "h", "d"],
    prism: ["w", "h", "d"],
    plane: ["w", "h"],
    ico: ["r"],
    outline: [],
    column: ["h"],
    glb: ["scale"],
    display: ["w", "h"],
  }[kind];
  const raw = record(s.params);
  const params = Object.fromEntries(
    keys.map((k) => [k, finite(raw[k], 0.0001)])
  );
  const out: SolidDef = {
    code: label(s.code),
    name: label(s.name),
    kind,
    params,
    pos: vec(s.pos),
    rot: vec(s.rot ?? [0, 0, 0]),
    room: s.room === true,
    floorTone: s.floorTone === true,
  };
  if (kind === "outline" || kind === "column") {
    check(Array.isArray(s.outline));
    out.outline = s.outline.map((p: unknown): Vec2 => {
      check(Array.isArray(p) && p.length === 2);
      return [finite(p[0]), finite(p[1])];
    });
    check(validOutline(out.outline), {
      ja: "面の輪郭が1つの面になりません",
      en: "The outline doesn't form one surface",
    });
  }
  if (kind === "display") {
    check(Array.isArray(s.pixels) && s.pixels.length === 2);
    out.pixels = [pixels(s.pixels[0]), pixels(s.pixels[1])];
  }
  if (kind === "glb") {
    check(typeof s.hash === "string" && isSha256Hex(s.hash), {
      ja: "GLB の識別子が不正です",
      en: "The GLB identifier is invalid",
    });
    out.hash = s.hash;
    const groups = s.groups ?? [];
    check(Array.isArray(groups));
    const used = new Set<number>();
    out.groups = groups.map((group: unknown) => {
      check(Array.isArray(group) && group.length >= 2);
      return group.map((index: unknown) => {
        check(
          typeof index === "number" &&
            Number.isSafeInteger(index) &&
            index >= 0 &&
            !used.has(index)
        );
        used.add(index);
        return index;
      });
    });
  }
  return out;
}
/** 識別子を持たないステージのプロジェクタは、並び順で呼ぶ。 */
export const projectorCode = (
  { code }: Pick<ProjectorDef, "code">,
  index: number
) => code ?? `PJ${index + 1}`;
function projector(value: unknown, index: number): ProjectorDef {
  const p = record(value);
  return {
    code: p.code === undefined ? `PJ${index + 1}` : label(p.code),
    pos: vec(p.pos),
    target: vec(p.target),
    rot: p.rot === undefined ? undefined : vec(p.rot),
    width: pixels(p.width),
    height: pixels(p.height),
    throwRatio: finite(p.throwRatio, 0.2, 100),
    shiftV: finite(p.shiftV ?? 0, -10, 10),
    mount: label(p.mount),
    ...(p.rough === true && { rough: true }),
  };
}
function rooms(value: unknown, solids: SolidDef[]): RoomDef[] {
  check(Array.isArray(value) && value.length <= MAX_SOLIDS);
  const free = new Map(solids.map((s) => [s.code, s]));
  const out = value.map((item: unknown) => {
    const r = record(item);
    const raw = record(r.faces);
    const size = (n: unknown) => finite(n, ROOM_MIN, ROOM_MAX);
    const room: RoomDef = {
      code: label(r.code),
      w: size(r.w),
      d: size(r.d),
      h: size(r.h),
      pos: vec(r.pos),
      faces: {},
    };
    for (const side of roomSides) {
      if (raw[side] === undefined) continue;
      const code = label(raw[side]);
      const face = free.get(code);
      check(face && fits(room, side, face), {
        ja: "部屋の寸法と面の位置が合いません",
        en: "The room size doesn't match its surfaces",
      });
      // 1 枚の面を 2 つの部屋で使わせない。
      free.delete(code);
      room.faces[side] = code;
    }
    check(Object.keys(room.faces).length > 0, {
      ja: "面のない部屋は保存できません",
      en: "A room needs at least one surface",
    });
    return room;
  });
  check(new Set(out.map((r) => r.code)).size === out.length, {
    ja: "部屋の識別子が重複しています",
    en: "Two rooms have the same code",
  });
  return out;
}
function points(value: unknown): PointDef[] {
  check(Array.isArray(value));
  check(value.length <= MAX_POINTS, {
    ja: `基準点は${MAX_POINTS}個までです`,
    en: `You can have up to ${MAX_POINTS} reference points`,
  });
  const out = value.map((item: unknown) => {
    const p = record(item);
    return { code: label(p.code), name: label(p.name), pos: vec(p.pos) };
  });
  check(new Set(out.map((p) => p.code)).size === out.length, {
    ja: "基準点の識別子が重複しています",
    en: "Two reference points have the same code",
  });
  return out;
}
/**
 * 平らな面に四角く映すプロジェクタの画面か (#1477)。映った絵の大きさと高さだけで決まるので、
 * ディスプレイと同じ立体として持ち、識別子で見分ける。
 */
export const projected = ({ code }: Pick<SolidDef, "code">) =>
  /^PS\d+$/.test(code);
/** プロジェクタの番号。立体に当てる台は `PJ1`、平らな面に映す台は `PS1` の形で持つ (#1514)。 */
export const lampNumber = (code: string) =>
  Number(/^P[JS](\d+)$/.exec(code)?.[1] ?? Infinity);
/**
 * 出力の並び。プロジェクタ、ディスプレイの順で、画面の番号も Cast もこの順に数える。
 * 平らな面に映す台は立体として持つので、番号でプロジェクタの並びに戻す。
 */
export function outputsOf({
  projectors,
  solids,
}: {
  projectors: readonly Pick<
    ProjectorDef,
    "code" | "mount" | "width" | "height"
  >[];
  solids: readonly Pick<SolidDef, "code" | "name" | "pixels">[];
}): StageOutput[] {
  const lamps = projectors.map((p, i) => ({
    code: projectorCode(p, i),
    name: p.mount,
    width: p.width,
    height: p.height,
  }));
  const screens = solids.flatMap(({ code, name, pixels }) =>
    pixels ? [{ code, name, width: pixels[0], height: pixels[1] }] : []
  );
  const flat = screens.filter(projected);
  if (!flat.length) return [...lamps, ...screens];
  return [
    ...[...lamps, ...flat].sort((a, b) =>
      lampNumber(a.code) > lampNumber(b.code)
        ? 1
        : lampNumber(a.code) < lampNumber(b.code)
          ? -1
          : 0
    ),
    ...screens.filter((s) => !projected(s)),
  ];
}
export function parseStage(value: unknown): StageInput {
  const s = record(value);
  check(isVisibility(s.visibility), {
    ja: "公開範囲を選んでください",
    en: "Choose a visibility",
  });
  const scene = record(s.scene);
  check(Array.isArray(scene.solids) && scene.solids.length >= 1, {
    ja: "映す面がありません。部屋か立体を追加してください",
    en: "There's nothing to project on. Add a room or an object",
  });
  check(scene.solids.length <= MAX_SOLIDS, {
    ja: "立体と部屋の面は128個までです",
    en: "You can have up to 128 objects and room surfaces",
  });
  check(Array.isArray(scene.projectors));
  const solids = scene.solids.map(solid);
  const projectors = scene.projectors.map(projector);
  const outputs = outputsOf({ projectors, solids });
  check(outputs.length >= 1 && outputs.length <= MAX_OUTPUTS, {
    ja: "プロジェクタとディスプレイを、合わせて1〜16台置いてください",
    en: "Place 1–16 projectors and displays in total",
  });
  check(new Set(outputs.map((o) => o.code)).size === outputs.length, {
    ja: "出力の識別子が重複しています",
    en: "Two outputs have the same code",
  });
  check(new Set(solids.map((s) => s.code)).size === solids.length, {
    ja: "立体の識別子が重複しています",
    en: "Two objects have the same code",
  });
  return {
    name: label(s.name),
    visibility: s.visibility,
    scene: {
      solids,
      projectors,
      seat: vec(scene.seat),
      ...(scene.rooms !== undefined && { rooms: rooms(scene.rooms, solids) }),
      ...(scene.points !== undefined && { points: points(scene.points) }),
    },
  };
}

/** used には、消した点の識別子も入れる。別の点と取り違えないため。 */
export function nextPointCode(used: ReadonlySet<string>) {
  // eslint-disable-next-line p5stage/both-languages -- 保存する識別子。見せるときに stage-names.ts で訳す
  for (let i = 1; ; i++) if (!used.has("点" + i)) return "点" + i;
}

// ADR 0151 決定7。表示名、床の色、客席、部屋のまとまりと基準点は投影に影響しない。
export function changes(before: StageScene, after: StageScene) {
  const geometry = (scene: StageScene) =>
    scene.solids.map(
      ({ code, kind, pos, rot, params, outline, hash, groups }) => ({
        code,
        kind,
        pos,
        rot,
        params,
        outline,
        hash,
        groups,
      })
    );
  const optics = (scene: StageScene) =>
    scene.projectors.map(
      ({ pos, rot, target, width, height, throwRatio, shiftV }) => ({
        pos,
        rot,
        target,
        width,
        height,
        throwRatio,
        shiftV,
      })
    );
  // 送る映像の大きさだけを変えても、面の形は変わらない。
  const pixels = (scene: StageScene) =>
    scene.solids.flatMap((s) => (s.pixels ? [s.pixels] : []));
  const sent = (scene: StageScene) =>
    JSON.stringify([optics(scene), pixels(scene)]);
  const shape =
    JSON.stringify(geometry(before)) !== JSON.stringify(geometry(after));
  return {
    shape,
    projection: shape || sent(before) !== sent(after),
  };
}
