// 画面の証跡を Gyazo へ上げ、PR に貼る一覧を作る (ci.yml の shots ジョブ)。
//
// Gyazo API は全リクエストの合計で 1 日 12,500 回まで (https://gyazo.com/api/docs/errors)。
// 全場面を毎回上げると PR が多い日に使い切るので、枠は新しい画像に使う (#1418)。
//
// - **1 バイトも違わない画像は上げ直さない。** 直近の PR のコメントに貼った URL を使い回す。
//   コメントの画像には中身の指紋を添えてあり、それがそのまま台帳になる。
//   わずかな違いは同じとみなさない (1px の線の変化を隠さない — ADR 0160)
// - **429 (上限) と 401 / 403 (トークン) が返ったら、以降は上げない。** 使い回せる画像は貼る
//
// 使い方: node scripts/share-shots.ts <画像のディレクトリ> <manifest.json>...
//
// 出力 (カレントディレクトリ):
// - shots.tsv … 貼る画像 (説明・URL・指紋)
// - shots-missing.txt … 貼れない場面の説明
// - $GITHUB_OUTPUT の `limited=true` … 上限に達した (画像を artifact に残す合図)

import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

/** 証跡のコメントの見出し。コメントを書く側 (ci.yml) と同じ文字列。 */
export const MARKER = "## 📸 画面の証跡";

/** 台帳として読むコメントの数 (100 件 × ページ)。証跡以外のコメントも含む。 */
const LEDGER_PAGES = 3;

export interface Shot {
  readonly file: string;
  readonly caption: string;
}

interface Shared {
  readonly caption: string;
  readonly url: string;
  readonly hash: string;
}

interface Uploaded {
  readonly status: number | string;
  readonly url?: string | undefined;
  readonly message?: string | undefined;
}

interface Comment {
  readonly body?: string | null;
  readonly user?: { readonly login?: string } | null;
}

/** 画像の中身の指紋。 */
export function fingerprint(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

/**
 * コメントから「指紋 → URL」を集める。同じ指紋は先 (新しいコメント) を採る。
 * 誰でも書けるコメントから URL を拾わないよう、CI が書いたものだけを見る。
 */
export function readLedger(comments: readonly Comment[]): Map<string, string> {
  const ledger = new Map<string, string>();
  for (const { body, user } of comments) {
    if (user?.login !== "github-actions[bot]" || !body?.includes(MARKER)) {
      continue;
    }
    for (const [, url, hash] of body.matchAll(
      /\]\((https:\/\/i\.gyazo\.com\/[0-9a-f]{32}\.\w+)\)<!-- ([0-9a-f]{16}) -->/g
    )) {
      if (hash && url && !ledger.has(hash)) ledger.set(hash, url);
    }
  }
  return ledger;
}

/** 上げるか使い回すかを決めながら、場面を順に片付ける。 */
export async function shareShots({
  shots,
  read,
  ledger,
  isAlive,
  upload,
}: {
  shots: readonly Shot[];
  read: (file: string) => Uint8Array | null;
  ledger: ReadonlyMap<string, string>;
  isAlive: (url: string) => Promise<boolean>;
  upload: (shot: Shot, bytes: Uint8Array) => Promise<Uploaded>;
}) {
  const shared: Shared[] = [];
  const missing: string[] = [];
  const warnings: string[] = [];
  /** 使ってよいと分かった URL。同じ中身が 2 度出たときもここから引く。 */
  const usable = new Map<string, string>();
  let uploads = 0;
  let reused = 0;
  let stopped: "limit" | "token" | null = null;
  let skipped = 0;

  for (const shot of shots) {
    const bytes = read(shot.file);
    if (bytes === null) {
      missing.push(`${shot.caption} (撮れていない)`);
      continue;
    }
    const hash = fingerprint(bytes);
    const known = ledger.get(hash);
    // Gyazo の側で消された画像は使い回さない (画像の配信は API の回数に入らない)。
    if (!usable.has(hash) && known !== undefined && (await isAlive(known))) {
      usable.set(hash, known);
    }
    const url = usable.get(hash);
    if (url !== undefined) {
      reused += 1;
      shared.push({ caption: shot.caption, url, hash });
      continue;
    }
    if (stopped !== null) {
      skipped += 1;
      continue;
    }

    uploads += 1;
    const result = await upload(shot, bytes);
    if (result.url) {
      usable.set(hash, result.url);
      shared.push({ caption: shot.caption, url: result.url, hash });
      continue;
    }
    warnings.push(
      `${shot.file} を Gyazo へ上げられませんでした (HTTP ${result.status}: ${result.message ?? ""})`
    );
    if (result.status === 429) stopped = "limit";
    else if (result.status === 401 || result.status === 403) stopped = "token";
    if (stopped !== null) skipped += 1;
    else {
      missing.push(
        `${shot.caption} (Gyazo へ上げられなかった: HTTP ${result.status})`
      );
    }
  }

  if (stopped === "limit") {
    missing.push(
      `前と違う画像 ${skipped} 枚 (Gyazo API の 1 日の上限に達した。画像は実行の artifact \`shots\` にある)`
    );
  } else if (stopped === "token") {
    missing.push(
      `前と違う画像 ${skipped} 枚 (GYAZO_ACCESS_TOKEN が受け付けられない)`
    );
    warnings.push(
      "GYAZO_ACCESS_TOKEN が受け付けられません。失効していないか、リポジトリシークレットの値を確かめてください"
    );
  }
  return {
    shared,
    missing,
    warnings,
    uploads,
    reused,
    limited: stopped === "limit",
  };
}

/** 直近のコメントを読む。読めなければ空で続ける (全部を上げるだけで、証跡は出る)。 */
async function recentComments(): Promise<Comment[]> {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const pages = Array.from({ length: LEDGER_PAGES }, async (_, i) => {
    const response = await fetch(
      `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/issues/comments?sort=updated&direction=desc&per_page=100&page=${i + 1}`,
      {
        headers: { authorization: `Bearer ${GITHUB_TOKEN}` },
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as Comment[];
  });
  try {
    return (await Promise.all(pages)).flat();
  } catch (error) {
    console.log(
      `::warning::前に貼った画像を調べられないため、すべて上げます (${error})`
    );
    return [];
  }
}

async function isAlive(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function gyazoUploader(token: string, pr: string) {
  return async (
    { file, caption }: Shot,
    bytes: Uint8Array
  ): Promise<Uploaded> => {
    const form = new FormData();
    form.set("access_token", token);
    form.set("title", `p5stage PR #${pr} — ${caption}`);
    form.set("imagedata", new Blob([new Uint8Array(bytes)]), basename(file));
    try {
      const response = await fetch("https://upload.gyazo.com/api/upload", {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
      const text = await response.text();
      let json: { url?: string; message?: string };
      try {
        json = JSON.parse(text);
      } catch {
        json = { message: text.replace(/\s+/g, " ").slice(0, 200) };
      }
      return { status: response.status, url: json.url, message: json.message };
    } catch (error) {
      return { status: "接続エラー", message: String(error) };
    }
  };
}

if (import.meta.main) {
  const [dir, ...manifests] = process.argv.slice(2);
  if (!dir) throw new Error("画像のディレクトリを指定してください");
  // 貼り付けで紛れ込んだ前後の空白・改行は Gyazo に 401 で弾かれるので落とす。
  const token = (process.env.GYAZO_ACCESS_TOKEN ?? "").replace(/\s/g, "");
  if (token === "") {
    // fork の PR にはコメントを書く権限も無いので、shots.tsv を置かずに終わる。
    console.log(
      "::notice::GYAZO_ACCESS_TOKEN が未設定のため画面の証跡は共有しません"
    );
    process.exit(0);
  }

  const shots = manifests
    .filter((path) => existsSync(path))
    .flatMap((path) => JSON.parse(readFileSync(path, "utf8")) as Shot[]);
  if (shots.length === 0) console.log("::warning::画面の証跡が撮れていません");

  const result = await shareShots({
    shots,
    read: (file) => {
      const path = join(dir, file);
      return existsSync(path) ? readFileSync(path) : null;
    },
    ledger: readLedger(shots.length === 0 ? [] : await recentComments()),
    isAlive,
    upload: gyazoUploader(token, process.env.PR_NUMBER ?? ""),
  });

  // 1 枚も貼れなくても置く。次のステップが撮影の失敗を PR へ知らせられるように (#440)。
  writeFileSync(
    "shots.tsv",
    result.shared
      .map(({ caption, url, hash }) => `${caption}\t${url}\t${hash}\n`)
      .join("")
  );
  writeFileSync(
    "shots-missing.txt",
    result.missing.map((line) => `${line}\n`).join("")
  );
  for (const warning of result.warnings) console.log(`::warning::${warning}`);
  console.log(
    `画面の証跡 ${shots.length} 枚: Gyazo API ${result.uploads} 回、使い回し ${result.reused} 枚`
  );
  if (result.limited && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, "limited=true\n");
  }
}
