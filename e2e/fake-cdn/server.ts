/**
 * E2E 用の偽 CDN (#787)。既定のスケッチが読む p5.js (`P5_CDN_URL`) に、shared が依存している
 * npm の p5 で答える。
 *
 * 通常の E2E のブラウザは外部の名前を引けない (playwright.config.ts の既定の project)。CDN に
 * 届かない環境でも描画まで確かめられるよう、`cdn.jsdelivr.net` の名前だけをここ
 * (`127.0.0.1:FAKE_CDN_PORT`) へ振り向け、自己署名の証明書を受け入れさせる。
 *
 * Playwright の route で差し替えないのは、route を 1 本でも張るとそのコンテキストの**すべての要求**が
 * 横取りされ、キャッシュも切られるため。遷移のアニメーション・フォーカス・ログインを挟む遷移の
 * 検査が崩れた。名前の振り向けならブラウザの通信はそのままで、URL・テンプレートの `<script src>`・
 * 実行オリジンの CSP も実物どおりに踏まれる。
 *
 * 配る中身が本物の CDN と同じかは `p5-cdn.spec.ts` (振り向けない別の project) が確かめる。
 *
 * **知らないパスは 404 にして stderr に出す**。既定のスケッチが別の URL を読み始めたら、黙って
 * 通らないのではなく、どこを叩いたかがログに残る。
 *
 * 証明書は起動のたびに `openssl` で作り、一時ディレクトリに置く (鍵をリポジトリに置かない)。
 * ブラウザは `--ignore-certificate-errors` で受け入れるので、中身は問わない。
 *
 * Node で直接動かす (型注釈は実行時に落とされる)。`node e2e/fake-cdn/server.ts <port>`
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Node が直接実行するファイルなので、相対 import には拡張子が要る。
import { P5_CDN_URL, readP5Script } from "../p5.ts";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error("使い方: node e2e/fake-cdn/server.ts <port>");
}

/** 自己署名の証明書と鍵を作る (1 日だけ有効。起動のたびに作り直す)。 */
function selfSignedCertificate(): { cert: Buffer; key: Buffer } {
  const directory = mkdtempSync(join(tmpdir(), "p5stage-fake-cdn-"));
  try {
    const host = new URL(P5_CDN_URL).hostname;
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        `/CN=${host}`,
        "-addext",
        `subjectAltName=DNS:${host}`,
        "-keyout",
        join(directory, "key.pem"),
        "-out",
        join(directory, "cert.pem"),
      ],
      { stdio: "ignore" }
    );
    return {
      cert: readFileSync(join(directory, "cert.pem")),
      key: readFileSync(join(directory, "key.pem")),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const p5Path = new URL(P5_CDN_URL).pathname;
const p5Body = readP5Script();

const server = createServer(selfSignedCertificate(), (request, response) => {
  const { pathname } = new URL(request.url ?? "/", P5_CDN_URL);
  if (request.method === "GET" && pathname === p5Path) {
    // jsDelivr と同じ形で答える (スクリプトとして読め、どのオリジンからも取れ、版付きの URL なので
    // 長く持ってよい)。
    response.writeHead(200, {
      "content-type": "application/javascript; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=31536000, immutable",
    });
    response.end(p5Body);
    return;
  }
  console.error(`[fake-cdn] 知らない要求: ${request.method} ${request.url}`);
  response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  response.end("not found");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[fake-cdn] https://127.0.0.1:${port}${p5Path}`);
});
