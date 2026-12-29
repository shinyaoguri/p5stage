/**
 * 今開ける PR のデモ (#1607)。`/admin/deployments` が使う。
 *
 * デモを配った Actions が残す GitHub の Deployments (環境名 `demo`) から読む。公開の記録だが、
 * 資格の無い呼び出しは回数の枠が小さいので、OAuth App の資格 (公開情報の読み出し専用) で読む。
 */
import { headers, type GistAuth } from "../github/gist";
import type { Change, ChangeKind } from "./deployments";

const REPO = "repos/shinyaoguri/p5stage";
const TIMEOUT_MS = 5000;
/** 同時に置ける数。番号をこれで割った余りが同じ PR どうしは、後から配った方だけが残る。 */
const SLOTS = 5;
/** 1 つの場所で、成功した配信をどこまでさかのぼって探すか。 */
const LOOK_BACK = 3;

export interface Demos {
  /** PR の番号から、デモを開く URL。 */
  readonly urls: ReadonlyMap<number, string>;
  /** まだマージしていない、デモのある PR。新しい順。 */
  readonly open: readonly Change[];
}

const NONE: Demos = { urls: new Map(), open: [] };

/** 合言葉の画面を通る URL。ほかのパスは、合言葉の前だと開けない。 */
export const demoUrl = (number: number) =>
  `https://pr${number}-demo.p5stage.org/_demo/login`;

type Fields = Record<string, unknown>;
type Read = (path: string) => Promise<readonly Fields[]>;

/** 場所ごとに、最後に成功した配信の PR を選ぶ。 */
async function liveDemos(read: Read): Promise<Map<number, string>> {
  const slots = new Map<number, { id: number; number: number }[]>();
  // 新しい順に返る。
  for (const { id, ref } of await read(
    `${REPO}/deployments?environment=demo&per_page=100`
  )) {
    const number = Number(/^refs\/pull\/(\d+)\//.exec(String(ref))?.[1]);
    if (typeof id !== "number" || !number) continue;
    const slot = slots.get(number % SLOTS) ?? [];
    slots.set(number % SLOTS, [...slot, { id, number }]);
  }
  const live = await Promise.all(
    [...slots.values()].map(async (deployments) => {
      for (const { id, number } of deployments.slice(0, LOOK_BACK)) {
        const [latest] = await read(
          `${REPO}/deployments/${id}/statuses?per_page=1`
        );
        if (latest?.state !== "success") continue;
        // 記録にある URL が決まった形のときだけ、リンクにする。
        const url = demoUrl(number);
        return latest.environment_url === url ? [[number, url] as const] : [];
      }
      return [];
    })
  );
  return new Map(live.flat());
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
