/**
 * 環境ごとに使える機能の表 (#1597 / ADR 1280 の追記)。`/admin/deployments` が使う。
 *
 * 段階の表 (`lib/release/stages.ts`) は版ごとに違う。この画面を動かしている版の表ではなく、
 * 各環境に出ている版の表 (配信の記録に載っている) から組む。この版の表からは、名前の漏れを
 * 型検査で見つけるために、機能の一覧だけを使う。
 */
import type { Environment } from "@p5stage/shared";

import { offered, type Feature } from "../release/stages";
import type { PerEnvironment } from "./deployments";

/** ある版の段階の表。この版の知らない機能もありうる。 */
export type Phases = Readonly<Record<string, Environment>>;

/**
 * 画面での名前と、同じ名前の中での区別。並びは表の並び。
 * 同じ名前の機能は、環境ごとの違いが同じなら 1 行にまとめる。
 */
export const FEATURE_NAMES: Record<Feature, readonly [string, string?]> = {
  englishDefault: ["英語の画面"],
  stageViewing: ["ステージ", "見る"],
  stageEditing: ["ステージ", "作る"],
  studioParticipation: ["スタジオ", "見る・参加する"],
  studioHosting: ["スタジオ", "開く"],
  liveViewing: ["ライブ", "見る"],
  liveBroadcasting: ["ライブ", "配信する"],
  castPerforming: ["Cast"],
  personalCollections: ["個人のコレクション"],
  followNotices: ["フォローとお知らせ"],
  editorCustomization: ["Backstage"],
  revisionNotes: ["版のメモ"],
};

export interface Cell {
  readonly usable: boolean;
  /** 使えるかどうかが変わるまでの、配信か昇格の回数。変わる予定が無ければ null。 */
  readonly changesIn: 1 | 2 | null;
}

export interface FeatureRow {
  readonly name: string;
  readonly cells: PerEnvironment<Cell>;
}

const PHASES: readonly unknown[] = [
  "dev",
  "beta",
  "production",
] satisfies Environment[];

/** 知らない段階が混ざっていれば null。 */
export function readPhases(value: unknown): Phases | null {
  if (typeof value !== "object" || value === null) return null;
  const phases = Object.entries(value);
  return phases.length > 0 &&
    phases.every(([, phase]) => PHASES.includes(phase))
    ? (Object.fromEntries(phases) as Phases)
    : null;
}

/** 版が進む順。 */
const ORDER = ["dev", "beta", "production"] as const;

export function featureRows(phases: PerEnvironment<Phases>): FeatureRow[] {
  /** `source` に出ている版を `target` に置いたとき、使えるか。 */
  const usable = (
    feature: string,
    target: Environment,
    source: Environment
  ) => {
    const phase = phases[source][feature];
    if (phase !== undefined) return offered(target, phase);
    // 段階の無い機能はどの環境でも出る (stages.ts)。先の版にだけあるなら、まだ届いていない機能。
    return !ORDER.slice(0, ORDER.indexOf(source)).some(
      (newer) => phases[newer][feature] !== undefined
    );
  };
  const cell = (feature: string, target: Environment): Cell => {
    const now = usable(feature, target, target);
    // 1 つ手前に出ている版、2 つ手前に出ている版の順に届く。
    const at = ORDER.indexOf(target);
    const changesIn =
      ([1, 2] as const).find((steps) => {
        const source = ORDER[at - steps];
        return source !== undefined && usable(feature, target, source) !== now;
      }) ?? null;
    return { usable: now, changesIn };
  };

  const known = Object.keys(FEATURE_NAMES);
  const recorded = new Set(ORDER.flatMap((e) => Object.keys(phases[e])));
  const features = [
    ...known.filter((feature) => recorded.has(feature)),
    // この画面より新しい版の機能は、名前が分からないので識別子のまま出す。
    ...[...recorded].filter((feature) => !known.includes(feature)),
  ].map((feature) => {
    const [name, detail] = Object.hasOwn(FEATURE_NAMES, feature)
      ? FEATURE_NAMES[feature as Feature]
      : [feature];
    const cells = {
      production: cell(feature, "production"),
      beta: cell(feature, "beta"),
      dev: cell(feature, "dev"),
    };
    return { name, detail, cells, key: JSON.stringify(cells) };
  });

  return features.flatMap(({ name, detail, cells, key }, i) => {
    const group = features.filter((other) => other.name === name);
    if (group.every((other) => other.key === key)) {
      return group[0] === features[i] ? [{ name, cells }] : [];
    }
    return [{ name: detail ? `${name} (${detail})` : name, cells }];
  });
}
