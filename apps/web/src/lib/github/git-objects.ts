/**
 * 版の Git コミットを組む (#980 / ADR 0152)。
 *
 * Gist は Git のリポジトリなので、版を Gist へ送る単位はコミットになる。p5stage は版を
 * 受け取った時点でコミットを組み、**その SHA を版の ID にする** (#908 の決定 2)。後から
 * Gist へ push しても同じ SHA になるので、版の URL・R2 のキー・D1 の台帳を作り替えずに済む。
 * そのため、ここは**同じ入力からは必ず同じバイト列を作る**純ロジックに保つ (時計・乱数・
 * 実行環境の時間帯を読まない)。
 *
 * Gist のツリーは平らで (ディレクトリを持てない)、ファイルはすべて通常のファイル
 * (`100644`) になる。Gist の画面と REST API が作る形と同じ。
 */

const encoder = new TextEncoder();

/** 組んだバイト列 (`ArrayBuffer` を持つ。Web Crypto・`Blob`・`fetch` の本文にそのまま渡せる)。 */
export type Bytes = Uint8Array<ArrayBuffer>;

/** Git のオブジェクトの種類。pack の種類番号は `git-pack.ts` が持つ。 */
export type GitObjectType = "blob" | "tree" | "commit";

/** 中身と SHA の組。`body` はヘッダ (`blob 12\0` など) を含まない。 */
export interface GitObject {
  readonly type: GitObjectType;
  readonly sha: string;
  readonly body: Bytes;
}

/** コミットの作者と記録者。 */
export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

/** 組んだコミット 1 つ。`objects` はコミット・ツリー・各ファイルの blob。 */
export interface GitCommit {
  readonly sha: string;
  /** 親のコミット。最初の版 (親が無い) は null。Gist は REST で作るので普通は付く。 */
  readonly parent: string | null;
  readonly tree: string;
  readonly objects: readonly GitObject[];
}

export interface GitCommitInput {
  /** ファイル名 → 中身。Gist に置く**一式**で、差分ではない (無いファイルは消える)。 */
  readonly files: Readonly<Record<string, string>>;
  /**
   * 中身を送らずに残すファイル (ファイル名 → 既に Gist にある blob の SHA — #982)。
   *
   * REST の PATCH は送らなかったファイルを残すが、コミットのツリーは一式なので、書かなければ
   * 消える。中身を受け取れないファイル (1MB 超・テキストでない) と、触れない作者自身の `LICENSE` をここで残す。
   * `files` と名前が重なってはいけない。
   */
  readonly kept?: Readonly<Record<string, string>>;
  readonly parent: string | null;
  readonly author: GitIdentity;
  /** 版ができた時刻 (ミリ秒)。Git は秒で持つので切り捨てる。 */
  readonly time: number;
  /** コミットのメッセージ。Gist の画面には出ない。空でもよい。 */
  readonly message: string;
}

/** SHA-1 の 16 進 40 桁。 */
const SHA_PATTERN = /^[0-9a-f]{40}$/;

export function isGitSha(value: string): boolean {
  return SHA_PATTERN.test(value);
}

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export function hexToBytes(hex: string): Bytes {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function concatBytes(parts: readonly Uint8Array[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export async function sha1Hex(bytes: Bytes): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return toHex(new Uint8Array(digest));
}

/** オブジェクトの SHA は `<種類> <長さ>\0` を前に付けた全体の SHA-1。 */
export async function gitObject(
  type: GitObjectType,
  body: Bytes
): Promise<GitObject> {
  const header = encoder.encode(`${type} ${body.length}\0`);
  return { type, sha: await sha1Hex(concatBytes([header, body])), body };
}

/**
 * Gist のファイル名として Git のツリーに置けるか。
 *
 * ツリーは平らなので区切り (`/`) を含められない。NUL はツリーの書式を壊す。`.`・`..`・
 * `.git` (大小を問わない) は `git fsck` が弾き、clone した側でリポジトリを壊しうる。
 * ここで弾くのは書式と安全のためで、Gist の画面が受け付ける名前かどうかの判断
 * (`gist-payload.ts`) とは別。
 */
export function isGitTreeFileName(name: string): boolean {
  if (name === "" || name === "." || name === "..") return false;
  if (name.toLowerCase() === ".git") return false;
  return !name.includes("/") && !name.includes("\0");
}

/**
 * Git の並べ方で比べる (ファイル名の UTF-8 のバイト順)。
 *
 * JavaScript の文字列の比較は UTF-16 の単位順で、BMP の後ろの方の文字 (U+E000 以降) と
 * サロゲートペアの文字とで UTF-8 のバイト順と逆になる。ツリーの並びが Git と違うと
 * `git fsck` が弾き、SHA も Git が組んだものと合わなくなる。ディレクトリは無いので
 * 末尾に `/` を足す規則は要らない。
 */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/**
 * 名前とメールに書けない文字を除く。
 *
 * コミットの書式は `名前 <メール> 時刻 時差` で、`<`・`>`・改行が混じると読めなくなる。
 * GitHub の login と noreply のアドレスには出ないが、呼び出し側の値を信じきらない。
 */
function identityPart(value: string): string {
  return value.replace(/[<>\n\r\0]/g, "").trim();
}

/**
 * GitHub の noreply のアドレスで作者を作る。
 *
 * 作者の本当のメールアドレスは知らないし、知っても書かない (Gist の履歴は公開 Gist なら
 * 誰でも clone できる)。`<ID>+<login>@users.noreply.github.com` は GitHub がその利用者の
 * ものとして扱う形で、Gist の版の一覧にも本人として出る。
 */
export function githubNoreplyIdentity(
  userId: number,
  login: string
): GitIdentity {
  return { name: login, email: `${userId}+${login}@users.noreply.github.com` };
}

/** ツリーに置く名前をバイト列にする。置けない名前なら投げる。 */
function treeName(name: string): Bytes {
  if (!isGitTreeFileName(name)) {
    throw new Error(
      `Git のツリーに置けないファイル名: ${JSON.stringify(name)}`
    );
  }
  return encoder.encode(name);
}

async function buildTree(
  files: Readonly<Record<string, string>>,
  kept: Readonly<Record<string, string>>
): Promise<{ tree: GitObject; blobs: GitObject[] }> {
  const written = await Promise.all(
    Object.entries(files).map(async ([name, content]) => ({
      name: treeName(name),
      blob: await gitObject("blob", encoder.encode(content)),
    }))
  );
  const keptEntries = Object.entries(kept).map(([name, sha]) => {
    if (Object.hasOwn(files, name)) {
      throw new Error(`書くファイルと残すファイルが重なる: ${name}`);
    }
    if (!isGitSha(sha)) throw new Error(`残すファイルの SHA が不正: ${sha}`);
    return { name: treeName(name), sha };
  });
  const entries = [
    ...written.map(({ name, blob }) => ({ name, sha: blob.sha })),
    ...keptEntries,
  ];
  if (entries.length === 0) {
    // Gist はファイルの無い版を持てない (REST でも最後の 1 つは消せない)。
    throw new Error("Gist の版にはファイルが 1 つ以上要る");
  }
  entries.sort((a, b) => compareBytes(a.name, b.name));

  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    parts.push(encoder.encode("100644 "), entry.name, new Uint8Array([0]));
    parts.push(hexToBytes(entry.sha));
  }
  return {
    tree: await gitObject("tree", concatBytes(parts)),
    blobs: written.map((entry) => entry.blob),
  };
}

/**
 * コミットの本文。
 *
 * 時差は常に `+0000` にする。作者の端末の時間帯を書くと、同じ版から違う SHA ができる
 * (版の ID が決まらない) うえ、住んでいる地域の手がかりを公開 Gist に残してしまう。
 */
function commitBody(
  tree: string,
  parent: string | null,
  author: GitIdentity,
  time: number,
  message: string
): Bytes {
  const seconds = Math.floor(time / 1000);
  if (!Number.isSafeInteger(seconds) || seconds < 0) {
    throw new Error(`コミットの時刻が不正: ${time}`);
  }
  const who = `${identityPart(author.name)} <${identityPart(author.email)}> ${seconds} +0000`;
  const lines = [`tree ${tree}`];
  if (parent !== null) lines.push(`parent ${parent}`);
  lines.push(`author ${who}`, `committer ${who}`, "");
  const text =
    message === "" || message.endsWith("\n") ? message : `${message}\n`;
  return encoder.encode(`${lines.join("\n")}\n${text}`);
}

/** ファイル一式から版のコミットを組む。 */
export async function buildGitCommit(
  input: GitCommitInput
): Promise<GitCommit> {
  if (input.parent !== null && !isGitSha(input.parent)) {
    throw new Error(`親のコミットの SHA が不正: ${input.parent}`);
  }
  const { tree, blobs } = await buildTree(input.files, input.kept ?? {});
  const commit = await gitObject(
    "commit",
    commitBody(tree.sha, input.parent, input.author, input.time, input.message)
  );
  return {
    sha: commit.sha,
    parent: input.parent,
    tree: tree.sha,
    objects: [commit, tree, ...blobs],
  };
}
