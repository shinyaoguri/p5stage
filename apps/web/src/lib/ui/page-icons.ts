// Astro でだけ描く絵。操作列の動的な参照 (ICONS[icon]) に含めず、ブラウザへは
// そのページに置いた SVG だけを HTML で送る (ADR 0149)。
import * as lucide from "lucide-static";

import { decorative } from "./icons";

export const PAGE_ICONS = {
  search: decorative(lucide.Search),
  sketchCount: decorative(lucide.FileText),
  joined: decorative(lucide.Calendar),
  rename: decorative(lucide.Pencil),
  revision: decorative(lucide.GitCommitHorizontal),
  switchSide: decorative(lucide.ArrowRightLeft),
  more: decorative(lucide.Ellipsis),
  previous: decorative(lucide.ArrowLeft),
  next: decorative(lucide.ArrowRight),
  skipBack: decorative(lucide.SkipBack),
  skipForward: decorative(lucide.SkipForward),
  pause: decorative(lucide.Pause),
  outputs: decorative(lucide.Monitor),
  mapping: decorative(lucide.VectorPolygon),
  check: decorative(lucide.Grid3x3),
  undo: decorative(lucide.Undo2),
  redo: decorative(lucide.Redo2),
  hidden: decorative(lucide.EyeOff),
  unlocked: decorative(lucide.LockOpen),
  fill: decorative(lucide.Maximize),
  ratio: decorative(lucide.Proportions),
  // ステージエディタの足す棚 (#967 / ADR 0151)
  room: decorative(lucide.DoorOpen),
  solidBox: decorative(lucide.Box),
  solidPrism: decorative(lucide.TriangleRight),
  solidPolyhedron: decorative(lucide.Gem),
  solidPanel: decorative(lucide.Square),
  projector: decorative(lucide.Projector),
  measure: decorative(lucide.Ruler),
  referencePoint: decorative(lucide.MapPin),
  importModel: decorative(lucide.FileUp),
  move: decorative(lucide.Move),
  rotate: decorative(lucide.Rotate3d),
  frameSelection: decorative(lucide.Focus),
  resetView: decorative(lucide.House),
  resetPlacement: decorative(lucide.Undo2),
  layers: decorative(lucide.Layers),
} as const;
