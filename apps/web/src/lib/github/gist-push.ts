/**
 * 版のコミットをまとめて作者の Gist へ push する (#980 / ADR 0152)。
 *
 * Gist は Git のリポジトリで、`https://gist.github.com/<id>.git` へ Git の Smart HTTP で
 * push できる。REST の PATCH は 1 回で 1 版しか作れないが、push なら複数の版を 1 回で
 * 送れる (#908 の決定 3)。もう 1 つの違いは**先端の条件**で、push の命令は「今の先端が X なら
 * Y へ進める」の形をとり、GitHub の側がその条件を守る。別のタブや GitHub 上での直接の
 * 編集と競合しても上書きしない (REST の PATCH には無い保証。#664)。
 *
 * 流れは 2 往復だけ:
 * 1. `GET info/refs?service=git-receive-pack` で今の先端を確かめる
 * 2. 送るべきコミットがあれば、更新の命令と pack を `POST git-receive-pack` で送る
 *
 * 先端が送ろうとした最後の版なら何も送らない (応答を失った後の再送で重ならない)。
 * 途中の版なら続きだけを送る。どれでもなければ競合として止め、呼び出し側が作者に知らせる。
 * 送った後に受け手が ref の更新を断ったときは、もう 1 回先端を取り直して理由を確かめる。
 *
 * 叩くのは Worker で、作者自身のトークンを使う (ADR 0009・0010)。
 */

import { GistError, isRateLimited, retryAfterSeconds } from "./gist";
import { isGitSha, type GitCommit, type GitObject } from "./git-objects";
import { buildGitPack } from "./git-pack";
import {
  parseReceivePackAdvertisement,
  parseReportStatus,
  receivePackRequest,
  type RefAdvertisement,
} from "./git-protocol";

/** push の結果。通信や認証の失敗は `GistError` で投げる。 */
export type GistPushResult =
  /** 送った。`commits` は今回送った版の数。 */
  | {
      readonly kind: "pushed";
      readonly ref: string;
      readonly from: string;
      readonly to: string;
      readonly commits: number;
    }
  /** 既に送ろうとした最後の版まで届いていた。何も送っていない。 */
  | { readonly kind: "up_to_date"; readonly ref: string; readonly to: string }
  /**
   * 上書きせずに止めた。
   *
   * - `diverged` Gist の先端が p5stage の知らない版になっている (直接の編集・別の送り手)。
   *   先端を確かめてから送るまでの間に先へ進められた場合も、受け手が断ってここに来る
   * - `branch` ブランチが 1 本ではない。どこへ送るべきか決められない
   */
  | {
      readonly kind: "conflict";
      readonly reason: "diverged" | "branch";
      readonly remoteTip: string | null;
    };

export interface GistPushInput {
  /** Gist の Git の宛先 (`GIST_GIT_ORIGIN`)。E2E では偽の宛先を渡す (ADR 0013)。 */
  readonly gitOrigin: string;
  readonly gistId: string;
  /** 作者自身のトークン。 */
  readonly token: string;
  /** p5stage が知っている Gist の先端。`commits[0]` の親。 */
  readonly base: string;
  /** 送る版のコミット。古い順で、それぞれ前のコミットを親に持つ。 */
  readonly commits: readonly GitCommit[];
  /** テストで差し替える。 */
  readonly fetcher?: typeof fetch;
}

const ADVERTISEMENT_TYPE = "application/x-git-receive-pack-advertisement";
const RESULT_TYPE = "application/x-git-receive-pack-result";

/**
 * GitHub は Git の HTTPS でトークンをパスワードとして受け取る (ユーザー名は問わない)。
 * 開発用の OAuth App の `gist` の権限だけで通るかは、本番へ切り替える前に確かめる (#909)。
 */
const BASIC_USER = "x-access-token";

/**
 * Smart HTTP の相手は User-Agent が `git/` で始まるかを見ることがある。
 * GitHub の REST と同じく、自分を名乗る値も入れる。
 */
const USER_AGENT = "git/p5stage";

function gitUrl(origin: string, gistId: string, path: string): URL {
  return new URL(`/${encodeURIComponent(gistId)}.git/${path}`, origin);
}

function requestHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Basic ${btoa(`${BASIC_USER}:${token}`)}`,
    "User-Agent": USER_AGENT,
  };
}

/** 受け手の失敗を種類に分ける。本文は理由の判定にだけ使い、文言へ写さない。 */
async function toPushError(response: Response): Promise<GistError> {
  const text = await response.text().catch(() => undefined);
  if (isRateLimited(response, text)) {
    return new GistError(
      "rate_limit",
      "GitHub の利用制限に達しました。時間をおいてお試しください",
      retryAfterSeconds(response.headers, Date.now())
    );
  }
  if (response.status === 401) {
    return new GistError(
      "auth",
      "GitHub の認証が切れました。ログインし直してください"
    );
  }
  if (response.status === 404) {
    return new GistError("not_found", "Gist が見つかりません");
  }
  return new GistError(
    "api",
    `GitHub の Git がエラーを返しました (${response.status})`
  );
}

async function send(
  fetcher: typeof fetch,
  url: URL,
  init: RequestInit,
  expectedType: string
): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: "manual" });
  } catch {
    throw new GistError("network", "GitHub に接続できませんでした");
  }
  if (!response.ok) throw await toPushError(response);
  // 認証の画面などへ回されると 200 の HTML が来る。Git の応答だけを読む。
  const type = response.headers.get("content-type") ?? "";
  if (!type.startsWith(expectedType)) {
    throw new GistError("api", "GitHub の Git の応答が想定と違う形でした");
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * 渡されたコミットが `base` から 1 本につながっているか。崩れていれば呼び出し側の誤り。
 * 最後のコミットの SHA を返す。
 */
function assertChain(base: string, commits: readonly GitCommit[]): string {
  if (!isGitSha(base)) throw new Error(`base の SHA が不正: ${base}`);
  if (commits.length === 0) throw new Error("送るコミットが無い");
  let parent = base;
  for (const commit of commits) {
    if (commit.parent !== parent) {
      throw new Error(`コミット ${commit.sha} の親が ${parent} ではない`);
    }
    parent = commit.sha;
  }
  return parent;
}

/** ブランチが 1 本ならその名前と先端。Gist は普通 1 本 (`main`、古いものは `master`)。 */
function soleBranch(
  refs: ReadonlyMap<string, string>
): { ref: string; tip: string } | null {
  const branches = [...refs].filter(([name]) => name.startsWith("refs/heads/"));
  const only = branches[0];
  if (branches.length !== 1 || only === undefined) return null;
  return { ref: only[0], tip: only[1] };
}

/**
 * 送る分のオブジェクト。受け手の先端までの版にあったものは受け手が持っているので省く
 * (変わらないファイルの blob)。`base` より前のオブジェクトは手元に無いので、変わらない
 * ファイルでも最初の版の blob は送る (受け手が既に持っていても害は無い)。
 */
function objectsToSend(
  commits: readonly GitCommit[],
  sentCount: number
): GitObject[] {
  const known = new Set<string>();
  for (const commit of commits.slice(0, sentCount)) {
    for (const object of commit.objects) known.add(object.sha);
  }
  return commits
    .slice(sentCount)
    .flatMap((commit) => commit.objects)
    .filter((object) => !known.has(object.sha));
}

/** 今の先端の一覧を取る。 */
async function advertisement(
  fetcher: typeof fetch,
  input: GistPushInput
): Promise<RefAdvertisement> {
  const bytes = await send(
    fetcher,
    gitUrl(input.gitOrigin, input.gistId, "info/refs?service=git-receive-pack"),
    { headers: { ...requestHeaders(input.token), Accept: ADVERTISEMENT_TYPE } },
    ADVERTISEMENT_TYPE
  );
  try {
    return parseReceivePackAdvertisement(bytes);
  } catch {
    throw new GistError("api", "GitHub の Git の応答を解釈できませんでした");
  }
}

/** 版のコミットを Gist へ送る。 */
export async function pushGistCommits(
  input: GistPushInput
): Promise<GistPushResult> {
  const { base, commits } = input;
  const last = assertChain(base, commits);
  const fetcher = input.fetcher ?? fetch;

  const parsed = await advertisement(fetcher, input);
  const branch = soleBranch(parsed.refs);
  if (branch === null) {
    return { kind: "conflict", reason: "branch", remoteTip: null };
  }
  if (branch.tip === last) {
    return { kind: "up_to_date", ref: branch.ref, to: last };
  }
  // 受け手の先端が base なら全部を、送ろうとしている途中の版ならその後ろだけを送る。
  const sentCount =
    branch.tip === base
      ? 0
      : commits.findIndex((commit) => commit.sha === branch.tip) + 1;
  if (sentCount === 0 && branch.tip !== base) {
    return { kind: "conflict", reason: "diverged", remoteTip: branch.tip };
  }
  if (!parsed.capabilities.has("report-status")) {
    // 結果を受け取れないと、送れたかどうかを確かめられない。
    throw new GistError("api", "GitHub の Git が結果の報告に対応していません");
  }

  const pack = await buildGitPack(objectsToSend(commits, sentCount));
  const body = receivePackRequest(
    branch.ref,
    branch.tip,
    last,
    ["report-status"],
    pack
  );
  const result = await send(
    fetcher,
    gitUrl(input.gitOrigin, input.gistId, "git-receive-pack"),
    {
      method: "POST",
      headers: {
        ...requestHeaders(input.token),
        Accept: RESULT_TYPE,
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body,
    },
    RESULT_TYPE
  );

  let status;
  try {
    status = parseReportStatus(result);
  } catch {
    throw new GistError("api", "GitHub の Git の応答を解釈できませんでした");
  }
  if (status.unpackError !== null) {
    throw new GistError("rejected", "GitHub が送った版を受け付けませんでした");
  }
  const refStatus = status.refs.get(branch.ref);
  if (refStatus === undefined) {
    throw new GistError(
      "api",
      "GitHub の Git の応答に送った版の結果がありません"
    );
  }
  if (refStatus !== null) {
    // 断られた理由の文言は受け手 (Git の版) によって違う (GitHub は `cannot lock ref …`、
    // 手元の Git 2.43 は `failed to update ref`)。文言で分けず、先端を取り直して確かめる。
    const after = soleBranch((await advertisement(fetcher, input)).refs);
    if (after?.ref === branch.ref && after.tip === last) {
      return { kind: "up_to_date", ref: branch.ref, to: last };
    }
    if (after?.ref !== branch.ref || after.tip !== branch.tip) {
      return {
        kind: "conflict",
        reason: "diverged",
        remoteTip: after?.tip ?? null,
      };
    }
    throw new GistError("rejected", "GitHub が送った版を受け付けませんでした");
  }
  return {
    kind: "pushed",
    ref: branch.ref,
    from: branch.tip,
    to: last,
    commits: commits.length - sentCount,
  };
}
