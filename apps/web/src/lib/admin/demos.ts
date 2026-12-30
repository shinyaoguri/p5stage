/**
 * 今開ける PR のデモ (#1607)。`/admin/deployments` が使う。
 *
 * デモを配った Actions が残す GitHub の Deployments (環境名 `demo`) から読む。公開の記録だが、
 * 資格の無い呼び出しは回数の枠が小さいので、OAuth App の資格 (公開情報の読み出し専用) で読む。
 */
import { demoSlot } from "@p5stage/shared";

import { headers, type GistAuth } from "../github/gist";
import type { Change, ChangeKind } from "./deployments";

const REPO = "repos/shinyaoguri/p5stage";
const TIMEOUT_MS = 5000;
/** 読む配信の数。1 件ごとに要求が要るので絞る。これより古いデモは、残っていても出ない。 */
const LOOK_BACK = 30;

export interface Demos {
  /** PR の番号から、デモを開く URL。 */
  readonly urls: ReadonlyMap<number, string>;
  /** まだマージしていない、デモのある PR。新しい順。 */
  readonly open: readonly Change[];
}

const NONE: Demos = { urls: new Map(), open: [] };

/** ログインを通る URL。ほかのパスは、ログインの前だと開けない。 */
export const demoUrl = (number: number) =>
  `https://pr${number}-demo.p5stage.org/_demo/login`;

type Fields = Record<string, unknown>;
type Read = (path: string) => Promise<readonly Fields[]>;

/**
 * 場所ごとに、最後に成功した配信の PR を選ぶ。
 *
 * 一覧の `ref` はブランチの名前で、番号は成功した status の URL にしか無い。どの場所の配信かは
 * status を読むまで分からないので、新しいものからまとめて読む。
 */
async function liveDemos(read: Read): Promise<Map<number, string>> {
  // 新しい順に返る。
  const deployments = await read(
    `${REPO}/deployments?environment=demo&per_page=${LOOK_BACK}`
  );
  const latest = await Promise.all(
    deployments.map(async ({ id }) => {
      const [status] = await read(
        `${REPO}/deployments/${String(id)}/statuses?per_page=1`
      );
      return status;
    })
  );
  const slots = new Map<number, number>();
  for (const status of latest) {
    if (status?.state !== "success") continue;
    const url = String(status.environment_url);
    const number = Number(/^https:\/\/pr(\d+)-/.exec(url)?.[1]);
    // 記録にある URL が決まった形のときだけ、リンクにする。
    if (!number || url !== demoUrl(number)) continue;
    if (!slots.has(demoSlot(number))) slots.set(demoSlot(number), number);
  }
  return new Map([...slots.values()].map((n) => [n, demoUrl(n)]));
}

const KINDS: Record<string, ChangeKind> = {
  feat: "feature",
  fix: "fix",
  perf: "fix",
};

/** 読めなければ、デモは無いものとして続ける。 */
export async function fetchDemos(api: string, auth: GistAuth): Promise<Demos> {
  const read: Read = async (path) => {
    const response = await fetch(`${api}/${path}`, {
      headers: headers(auth),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body: unknown = await response.json();
    if (!Array.isArray(body)) throw new Error("一覧ではありません");
    return body as Fields[];
  };
  try {
    const urls = await liveDemos(read);
    if (urls.size === 0) return NONE;
    const pulls = await read(`${REPO}/pulls?state=open&per_page=100`);
    return {
      urls,
      open: pulls.flatMap(({ number, title }) => {
        if (typeof number !== "number" || !urls.has(number)) return [];
        const [, type = "", text = String(title)] =
          /^([a-z]+)(?:\([^)]*\))?!?: (.*)$/.exec(String(title)) ?? [];
        return [
          {
            kind: KINDS[type] ?? "other",
            title: text,
            number,
            url: `https://github.com/shinyaoguri/p5stage/pull/${number}`,
          },
        ];
      }),
    };
  } catch (error) {
    console.error("PR のデモを読めませんでした", error);
    return NONE;
  }
}
