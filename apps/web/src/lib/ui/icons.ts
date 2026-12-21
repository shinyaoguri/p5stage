import * as lucide from "lucide-static";

/** Astro の set:html とブラウザの両方で、絵は読み上げから外す。 */
export function decorative(svg: string): string {
  return svg.trim().replace("<svg", '<svg aria-hidden="true"');
}

/**
 * 操作名から絵を引く (ADR 0149)。使う絵だけをビルドに残すため、Lucide の名前は
 * 静的に参照する。色は currentColor、表示寸法は各部品の CSS が決める。
 */
export const ICONS = {
  add: decorative(lucide.Plus),
  close: decorative(lucide.X),
  expand: decorative(lucide.ChevronDown),
  cloudCheck: decorative(lucide.CloudCheck),
  cloudUpload: decorative(lucide.CloudUpload),
  panelOpen: decorative(lucide.PanelRightOpen),
  panelClose: decorative(lucide.PanelRightClose),
  save: decorative(lucide.Save),
  folder: decorative(lucide.Folder),
  newSketch: decorative(lucide.FilePlus),
  import: decorative(lucide.Upload),
  download: decorative(lucide.Download),
  visibility: decorative(lucide.Eye),
  settings: decorative(lucide.Settings),
  fullscreen: decorative(lucide.Maximize),
  exitFullscreen: decorative(lucide.Minimize),
  // GitHub のマークは公式の形を保つ。
  github:
    decorative(`<svg viewBox="0 0 16 16" fill="currentColor" stroke="none">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>
  </svg>`),
  // 実行・停止は 12px でも潰れないよう塗りで描く。
  play: decorative(`<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <polygon points="6,3 20,12 6,21"/>
  </svg>`),
  stop: decorative(`<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <rect x="5" y="5" width="14" height="14" rx="2"/>
  </svg>`),
  logout: decorative(lucide.LogOut),
  person: decorative(lucide.User),
  externalLink: decorative(lucide.ExternalLink),
  alert: decorative(lucide.TriangleAlert),
  image: decorative(lucide.Image),
  code: decorative(lucide.Code),
  pointer: decorative(lucide.MousePointer),
  // 狭い画面で上下に積むときも左右の形で通す (ADR 0032)。
  split: decorative(lucide.Columns2),
  tag: decorative(lucide.Tag),
  info: decorative(lucide.Info),
  history: decorative(lucide.History),
  share: decorative(lucide.Share2),
  lock: decorative(lucide.Lock),
  fork: decorative(lucide.GitFork),
  link: decorative(lucide.Link),
  broadcast: decorative(lucide.Radio),
  camera: decorative(lucide.Camera),
  cameraOff: decorative(lucide.CameraOff),
  reaction: decorative(lucide.Smile),
  trash: decorative(lucide.Trash2),
  heart: decorative(lucide.Heart),
  // スタジオは授業に限らないので、作品を並べる升目で示す。
  studio: decorative(lucide.LayoutGrid),
  view: decorative(lucide.PanelsTopLeft),
  // 「端末に従う」は明暗を半分ずつ塗り分ける (ADR 0070)。
  schemeSystem:
    decorative(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="9"/>
    <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>
  </svg>`),
  schemeLight: decorative(lucide.Sun),
  schemeDark: decorative(lucide.Moon),
} as const;

export type IconName = keyof typeof ICONS;
