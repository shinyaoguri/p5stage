import { isSha256Hex } from "@p5stage/shared";
import {
  isVisibility,
  TITLE_MAX_LENGTH,
  type Visibility,
} from "../sketches/sketch";

export const MAX_PROJECTORS = 16;
export const MODEL_BYTES = 20 * 1024 * 1024;
export const MAX_SOLIDS = 128;
export const SCENE_BYTES = 256 * 1024;
export type Vec3 = [number, number, number];
export type SolidKind = "box" | "prism" | "ico" | "plane" | "glb";
export interface SolidDef {
  code: string;
  name: string;
  kind: SolidKind;
  params: Record<string, number>;
  pos: Vec3;
  rot?: Vec3;
  room?: boolean;
  floorTone?: boolean;
  hash?: string;
  groups?: number[][];
}
export interface ProjectorDef {
  pos: Vec3;
  target: Vec3;
  width: number;
  height: number;
  throwRatio: number;
  shiftV?: number;
  mount: string;
  rot?: Vec3;
}
export interface StageScene {
  solids: SolidDef[];
  projectors: ProjectorDef[];
  seat: Vec3;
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
}
export class StageError extends Error {}
function check(ok: unknown, message = "模型の値が不正です"): asserts ok {
  if (!ok) throw new StageError(message);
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
    "名前を1〜100文字で入力してください"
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
  check(Number.isInteger(n), "解像度は整数で指定してください");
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
      kind === "glb"
  );
  const keys = {
    box: ["w", "h", "d"],
    prism: ["w", "h", "d"],
    plane: ["w", "h"],
    ico: ["r"],
    glb: ["scale"],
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
  if (kind === "glb") {
    check(
      typeof s.hash === "string" && isSha256Hex(s.hash),
      "GLB の識別子が不正です"
    );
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
function projector(value: unknown): ProjectorDef {
  const p = record(value);
  return {
    pos: vec(p.pos),
    target: vec(p.target),
    rot: p.rot === undefined ? undefined : vec(p.rot),
    width: pixels(p.width),
    height: pixels(p.height),
    throwRatio: finite(p.throwRatio, 0.2, 100),
    shiftV: finite(p.shiftV ?? 0, -10, 10),
    mount: label(p.mount),
  };
}
export function parseStage(value: unknown): StageInput {
  const s = record(value);
  check(isVisibility(s.visibility), "公開範囲を選んでください");
  const scene = record(s.scene);
  check(
    Array.isArray(scene.solids) &&
      scene.solids.length >= 1 &&
      scene.solids.length <= MAX_SOLIDS,
    "立体を1〜128個置いてください"
  );
  check(
    Array.isArray(scene.projectors) &&
      scene.projectors.length >= 1 &&
      scene.projectors.length <= MAX_PROJECTORS,
    "プロジェクタを1〜16台置いてください"
  );
  const solids = scene.solids.map(solid);
  check(
    new Set(solids.map((s) => s.code)).size === solids.length,
    "立体の識別子が重複しています"
  );
  return {
    name: label(s.name),
    visibility: s.visibility,
    scene: {
      solids,
      projectors: scene.projectors.map(projector),
      seat: vec(scene.seat),
    },
  };
}

// ADR 0151 決定7。表示名、床の色と客席は投影に影響しない。
export function changes(before: StageScene, after: StageScene) {
  const geometry = (scene: StageScene) =>
    scene.solids.map(({ code, kind, pos, rot, params, hash, groups }) => ({
      code,
      kind,
      pos,
      rot,
      params,
      hash,
      groups,
    }));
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
  const shape =
    JSON.stringify(geometry(before)) !== JSON.stringify(geometry(after));
  return {
    shape,
    projection:
      shape || JSON.stringify(optics(before)) !== JSON.stringify(optics(after)),
  };
}
