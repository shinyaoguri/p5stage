/**
 * 本番・Beta・Dev の進み具合 (#1280 / ADR 1280)。`/admin/deployments` が使う。
 *
 * データは配信のたびに Actions が作る (scripts/deployed-versions.mjs)。公開リポジトリの
 * ブランチにあるので、トークンは要らない。
 */
import { loopbackOrigin } from "../http/loopback-origin";
import { readPhases, type Phases } from "./features";

const RAW_ORIGIN = "https://raw.githubusercontent.com";
/** データの場所。E2E の偽 GitHub も同じパスで返す。 */
export const DEPLOYMENTS_PATH =
  "shinyaoguri/p5stage/deployed-versions/versions.json";
const LINK_PREFIX = "https://github.com/shinyaoguri/p5stage/";
const TIMEOUT_MS = 5000;

const KINDS = ["feature", "fix", "other"] as const;
export type ChangeKind = (typeof KINDS)[number];

export const KIND_LABELS: Record<ChangeKind, string> = {
  feature: "新機能",
  fix: "修正",
  other: "そのほか",
};

export interface Change {
  readonly kind: ChangeKind;
  readonly title: string;
  /** PR の番号。PR を通らなかったコミットは null。 */
  readonly number: number | null;
  readonly url: string;
}

/** 環境ごとの値。`waiting` は、その環境を待っている変更 (1 つ手前には出ている)。古い順。 */
export interface PerEnvironment<T> {
  readonly production: T;
  readonly beta: T;
  readonly dev: T;
}

export interface Deployments {
  readonly updatedAt: number;
  readonly deployedAt: PerEnvironment<number>;
  readonly waiting: PerEnvironment<readonly Change[]>;
  /** 各環境に出ている版の、機能の段階 (#1597)。記録に無ければ null。 */
  readonly phases: PerEnvironment<Phases> | null;
}

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};

function readTime(value: unknown): number {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw new Error("時刻を読めません");
  return time;
}

function readChanges(value: unknown): Change[] {
  if (!Array.isArray(value)) throw new Error("変更の一覧を読めません");
  return value.map((entry) => {
    const { kind, title, number, url } = fields(entry);
    const known = KINDS.find((k) => k === kind);
    if (
      known === undefined ||
      typeof title !== "string" ||
      typeof url !== "string" ||
      !url.startsWith(LINK_PREFIX)
    ) {
      throw new Error("変更を読めません");
    }
    return {
      kind: known,
      title,
      number: typeof number === "number" ? number : null,
      url,
    };
  });
}

/** 読めない段階があれば、誤った表を出さないよう null。ほかの表示は続ける。 */
function readTables(tables: Fields): PerEnvironment<Phases> | null {
  const production = readPhases(tables.production);
  const beta = readPhases(tables.beta);
  const dev = readPhases(tables.dev);
  return production && beta && dev ? { production, beta, dev } : null;
}

/** 形が違えば投げる。 */
export function parseDeployments(value: unknown): Deployments {
  const { updatedAt, deployedAt, waiting, phases } = fields(value);
  const at = fields(deployedAt);
  const lists = fields(waiting);
  return {
    updatedAt: readTime(updatedAt),
    deployedAt: {
      production: readTime(at.production),
      beta: readTime(at.beta),
      dev: readTime(at.dev),
    },
    waiting: {
      production: readChanges(lists.production),
      beta: readChanges(lists.beta),
      dev: readChanges(lists.dev),
    },
    phases: readTables(fields(phases)),
  };
}

/** 読めなければ null。`override` はループバックだけが効く (E2E と開発サーバのデモ)。 */
export async function fetchDeployments(
  override: string | undefined
): Promise<Deployments | null> {
  try {
    const response = await fetch(
      `${loopbackOrigin(override) ?? RAW_ORIGIN}/${DEPLOYMENTS_PATH}`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) }
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseDeployments(await response.json());
  } catch (error) {
    console.error("配信の状況を読めませんでした", error);
    return null;
  }
}

export interface TrackStop {
  /** 線の左端を 0、右端を 1 とした位置。 */
  readonly x: number;
  readonly environments: readonly (keyof PerEnvironment<unknown>)[];
}

export interface Track {
  readonly stops: readonly TrackStop[];
  readonly dots: readonly { readonly x: number; readonly change: Change }[];
  /** 隣り合う点のいちばん狭い間隔。点の大きさを決めるのに使う。 */
  readonly gap: number;
}

/** 件数がどれだけ偏っても、環境の名前どうしが重ならない幅。 */
const MIN_SEGMENT = 0.15;

/**
 * 線の上の位置。左が本番、右が Dev で、区間の長さは待っている変更の件数に比例する。
 * 同じ版の環境は 1 つの駅にまとめる。
 */
export function trackLayout({ waiting }: Deployments): Track {
  const { production, beta } = waiting;
  const total = production.length + beta.length;
  if (total === 0) {
    return {
      stops: [{ x: 0.5, environments: ["production", "beta", "dev"] }],
      dots: [],
      gap: 1,
    };
  }
  const middle =
    production.length === 0
      ? 0
      : beta.length === 0
        ? 1
        : Math.min(
            1 - MIN_SEGMENT,
            Math.max(MIN_SEGMENT, production.length / total)
          );
  const place = (changes: readonly Change[], from: number, to: number) =>
    changes.map((change, i) => ({
      x: from + ((to - from) * (i + 1)) / (changes.length + 1),
      change,
    }));
  const stops: TrackStop[] =
    middle === 0
      ? [
          { x: 0, environments: ["production", "beta"] },
          { x: 1, environments: ["dev"] },
        ]
      : middle === 1
        ? [
            { x: 0, environments: ["production"] },
            { x: 1, environments: ["beta", "dev"] },
          ]
        : [
            { x: 0, environments: ["production"] },
            { x: middle, environments: ["beta"] },
            { x: 1, environments: ["dev"] },
          ];
  return {
    stops,
    dots: [...place(production, 0, middle), ...place(beta, middle, 1)],
    gap: Math.min(
      ...[[production, middle] as const, [beta, 1 - middle] as const].flatMap(
        ([changes, width]) =>
          changes.length === 0 ? [] : [width / (changes.length + 1)]
      )
    ),
  };
}
