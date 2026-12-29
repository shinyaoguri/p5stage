export {
  OriginConfigError,
  SKETCH_KEY_LENGTH,
  SKETCH_KEY_PLACEHOLDER,
  disposableKey,
  disposableOrigin,
  isCastRunOrigin,
  resolveCastOrigin,
  resolveCastRunOriginTemplate,
  resolveOrigins,
  isSketchOrigin,
  resolveSketchOriginTemplate,
  sketchOrigin,
  sketchOriginKey,
  underSketchOriginParent,
} from "./origins";
export type { Origins, SketchOriginTemplate } from "./origins";

export {
  ASSET_TYPES,
  DEFAULT_ASSET_QUOTA_BYTES,
  DEFAULT_MAX_ASSET_BYTES,
  assetMimeForFileName,
  isAssetFileName,
  isAssetMime,
  isSha256Hex,
  sha256Hex,
} from "./assets";
export type { AssetMime } from "./assets";

export {
  ASSET_MANIFEST_FILE,
  ASSET_MANIFEST_VERSION,
  emptyAssetManifest,
  manifestDigests,
  manifestNameConflicts,
  parseAssetManifest,
  readAssetManifest,
  referencedDigests,
  serializeAssetManifest,
  withAssetManifest,
} from "./asset-manifest";
export type {
  AssetEntry,
  AssetManifest,
  AssetManifestResult,
} from "./asset-manifest";

export {
  ASSET_ROUTE_PREFIX,
  assetPath,
  assetUrl,
  assetUrlsForFiles,
  assetUrlsFromManifest,
} from "./asset-urls";

export {
  DEFAULT_FILE_NAMES,
  ENTRY_FILE,
  LICENSE_FILE,
  MAX_FILE_BYTES,
  MAX_FILE_COUNT,
  MAX_USER_FILE_COUNT,
  TITLE_FILE_MARKER,
  TITLE_FILE_PREFIX,
  fileByteLength,
  fileNameError,
  isReservedFileName,
  isTitleFileContent,
  isValidFileName,
  parseSketchFiles,
  validateSketchFiles,
} from "./files";
export type { SketchFiles } from "./files";
export type { Localized, LocalizedLanguage } from "./localized";

export {
  DEFAULT_SKETCH_FILES,
  P5_CDN_URL,
  P5_VERSION,
  PAST_DEFAULT_SKETCH_FILES,
} from "./defaults";

export {
  GATED_FEATURES,
  SKETCH_ALLOW,
  SKETCH_SANDBOX,
  SKETCH_VIEW_ALLOW,
  type GatedFeature,
} from "./embedding";

export {
  LUMA_CELLS,
  LUMA_COLUMNS,
  LUMA_ROWS,
  decodeLuma,
  encodeLuma,
} from "./luma";
export { shortcutAction } from "./shortcuts";
export type { ShortcutAction, ShortcutEvent } from "./shortcuts";

export {
  CAPTURE_MEDIA,
  FIXED_CANVAS_SETTINGS,
  CHANNEL,
  ACTIVITY_INTERVAL_MS,
  MIN_RUNNER_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  answersLuma,
  answersPing,
  envelope,
  isSupportedRunnerVersion,
  parseCaptureMedia,
  parseFixedCanvasSetting,
  parseHostName,
  parseGatedFeatures,
  parseHostMessage,
  parseRunnerMessage,
} from "./protocol";
export type {
  AssetUrls,
  CaptureMedia,
  FixedCanvasSetting,
  SketchKey,
  ConsoleErrorInfo,
  ConsoleErrorLocation,
  ConsoleLevel,
  Envelope,
  HostMessage,
  RunnerMessage,
  RunnerShortcut,
  TransitionRequest,
} from "./protocol";

export {
  MAX_THUMBNAIL_BYTES,
  MAX_THUMBNAIL_EDGE,
  MAX_THUMBNAIL_LAYOUT_EDGE,
  THUMBNAIL_MIME,
  THUMBNAIL_MARK_SEPARATOR,
  THUMBNAIL_ROUTE_PREFIX,
  formatThumbnailId,
  formatThumbnailLayout,
  parseThumbnailId,
  parseThumbnailLayout,
  readThumbnailLayout,
  thumbnailLayout,
  thumbnailMark,
  thumbnailPath,
  thumbnailSize,
} from "./thumbnails";
export type { ThumbnailId, ThumbnailLayout, ThumbnailSize } from "./thumbnails";

export {
  MAX_MOTION_BYTES,
  MAX_MOTION_EDGE,
  MOTION_BITS_PER_SECOND,
  MOTION_DURATION_MS,
  MOTION_FRAME_RATE,
  MOTION_MIMES,
  baseMime,
  formatMotionRef,
  isMotionMime,
  motionExtension,
  motionMimeForExtension,
  motionPath,
  parseMotionRef,
} from "./motion";
export type { MotionMime, MotionRef } from "./motion";

export {
  DEFAULT_TRANSITION_ID,
  DEFAULT_TRANSITION_MS,
  MAX_TRANSITION_MS,
  MIN_TRANSITION_MS,
  NO_TRANSITION,
  TRANSITION_EASING,
  TRANSITION_OPTIONS,
  clampTransitionMs,
  getTransition,
  isTransitionId,
} from "./transitions";
export type {
  LayerKeyframe,
  LayerPlan,
  LayerStyle,
  PreviewTransition,
  TransitionPlan,
} from "./transitions";

export {
  AI_TRAINING_CRAWLERS,
  ROBOTS_PATH,
  closedRobotsTxt,
  robotsResponse,
  siteRobotsTxt,
} from "./robots";

export {
  STATS_EVENT_PATH,
  STATS_MAX_BODY_BYTES,
  STATS_FEATURES,
  STATS_METRICS,
  STATS_SECONDS,
  STATS_SPEC_VERSION,
  STATS_STAGES,
  parseStatsEvent,
  statsEventBody,
} from "./stats";
export type { StatsEvent, StatsMetric, StatsPage, StatsStage } from "./stats";

export {
  CAST_FIT_MODES,
  DEFAULT_CAST_FIT_MODE,
  MAX_PERSPECTIVE_RATIO,
  QUAD_CORNERS,
  constrainQuadCorner,
  edgeRamps,
  fitRect,
  invertHomography,
  isConvexQuad,
  quadHomography,
  rectQuad,
  transformPoint,
} from "./cast-geometry";
export type {
  CastFitMode,
  Edges,
  Homography,
  Point,
  Quad,
  QuadCorner,
  Rect,
  Size,
} from "./cast-geometry";

export {
  CAST_COLOR_KEYS,
  CAST_MAPPING_VERSION,
  CAST_PATTERNS,
  CAST_PLACED_VERSION,
  CAST_OUTPUT_OVERSHOOT,
  MAX_CAST_OFF,
  MAX_CAST_CANVAS_EDGE,
  MAX_CAST_FACES,
  MAX_CAST_MASKS,
  MAX_CAST_MASK_POINTS,
  MIN_CAST_MASK_POINTS,
  PLAIN_CAST_COLOR,
  defaultCastMapping,
  defaultCastOutput,
  parseCastMapping,
  parseCastPlacement,
  parseOutputLayout,
} from "./cast-mapping";
export type {
  CastBeam,
  CastPattern,
  CastTest,
  CastBlend,
  CastColor,
  CastFace,
  CastMapping,
  CastMask,
  CastMaskMarks,
  CastOutput,
  CastPlacement,
  OutputLayout,
} from "./cast-mapping";

export { MAX_CAST_OUTPUTS, MAX_CAST_PLACEMENTS } from "./cast-view";
export type {
  CastThrow,
  Matrix34,
  OutputView,
  VenueMesh,
  VenuePart,
  ViewDraw,
  ViewShare,
} from "./cast-view";

export { DEMO_HEADER, DEMO_SLOTS, demoSlot, demoWorkerName } from "./demo";

export {
  environmentOrigins,
  isDemoName,
  hostSuffix,
  checkOrigins,
  type Environment,
} from "./environment";

export {
  RECEIVER_STATES,
  parseLayoutMessage,
  parseReceiverMessage,
  parseVenueMessage,
  readReceiverPlace,
  receiverUrl,
} from "./cast-receiver";
export type {
  LayoutMessage,
  ReceiverMessage,
  ReceiverMetrics,
  ReceiverPlace,
  VenueMessage,
  ReceiverState,
} from "./cast-receiver";

export {
  RESEARCH_LOG_EVENTS,
  RESEARCH_LOG_MAX_BATCH,
  RESEARCH_LOG_MAX_PER_PAGE,
  RESEARCH_LOG_TIME_STEP_MS,
  RESEARCH_LOG_VERSION,
  VISIT_MAX_MS,
  isResearchLogId,
  newResearchLogId,
  parseResearchLogEvents,
} from "./research-log";
export type {
  AppendResult,
  OwnLogCursor,
  OwnLogPage,
  OwnLogRow,
  ResearchLogService,
  ResearchLogEvent,
  ResearchLogKind,
  ResearchLogValues,
} from "./research-log";

export { isResearchRegion } from "./research-region";
export type { RegionSignals } from "./research-region";
