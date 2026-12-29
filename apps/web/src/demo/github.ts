/**
 * デモの中の偽 GitHub。ログインと Gist の読み書きだけに答える。
 *
 * E2E の偽 GitHub (e2e/fake-github) は Node のサーバで `git` も起こすので、Worker では動かない。
 * ログインは誰でも同じ 1 人になる。
 */
import { restFile } from "../../../../e2e/fake-github/rest-file.ts";

export const DEMO_VIEWER = { id: 9_200_001, login: "demo", avatar_url: null };
const TOKEN = "demo-access-token";

interface GistRow extends Record<string, SqlStorageValue> {
  id: string;
  version: string;
  owner_id: number;
  owner_login: string;
  description: string;
  is_public: number;
  files: string;
}

const notFound = () => Response.json({ message: "Not Found" }, { status: 404 });

function gistBody(gist: GistRow, base64: boolean) {
  const files = Object.entries(
    JSON.parse(gist.files) as Record<string, string>
  ).map(([name, content]) => [
    name,
    {
      filename: name,
      ...restFile(
        new TextEncoder().encode(content),
        `https://gist.githubusercontent.com/${gist.owner_login}/${gist.id}/raw/${encodeURIComponent(name)}`,
        { base64 }
      ),
    },
  ]);
  return {
    id: gist.id,
    html_url: `https://gist.github.com/${gist.owner_login}/${gist.id}`,
    description: gist.description,
    public: gist.is_public === 1,
    owner: { id: gist.owner_id, login: gist.owner_login },
    files: Object.fromEntries(files) as unknown,
    truncated: false,
    history: [{ version: gist.version }],
  };
}

function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function save(sql: SqlStorage, gist: GistRow): void {
  sql.exec(
    "INSERT OR REPLACE INTO demo_gists VALUES (?, ?, ?, ?, ?, ?, ?)",
    gist.id,
    gist.version,
    gist.owner_id,
    gist.owner_login,
    gist.description,
    gist.is_public,
    gist.files
  );
  sql.exec(
    "INSERT INTO demo_gist_versions (gist_id, version, files, committed_at) VALUES (?, ?, ?, ?)",
    gist.id,
    gist.version,
    gist.files,
    new Date().toISOString()
  );
}

/** 送られたファイルだけを当てる。`null` は消す (本物の PATCH と同じ)。 */
function patched(files: string, changes: unknown): string {
  const next = JSON.parse(files) as Record<string, string>;
  for (const [name, change] of Object.entries(changes ?? {})) {
    if (change === null) delete next[name];
    else next[name] = String((change as { content: unknown }).content);
  }
  return JSON.stringify(next);
}

export async function handleDemoGitHub(
  request: Request,
  sql: SqlStorage
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/login/oauth/authorize") {
    const back = new URL(url.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("code", "demo");
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    return new Response(null, {
      status: 302,
      headers: { Location: back.href },
    });
  }
  if (path === "/login/oauth/access_token")
    return Response.json({
      access_token: TOKEN,
      token_type: "bearer",
      scope: "gist",
    });
  if (path === "/user") return Response.json(DEMO_VIEWER);

  const base64 = (request.headers.get("Accept") ?? "").includes("base64");
  const body =
    request.method === "POST" || request.method === "PATCH"
      ? await request.json<{
          description?: string;
          public?: boolean;
          files?: unknown;
        }>()
      : {};

  if (path === "/gists" && request.method === "POST") {
    const gist: GistRow = {
      id: randomHex(16),
      version: randomHex(20),
      owner_id: DEMO_VIEWER.id,
      owner_login: DEMO_VIEWER.login,
      description: body.description ?? "",
      is_public: body.public === true ? 1 : 0,
      files: patched("{}", body.files),
    };
    save(sql, gist);
    return Response.json(gistBody(gist, base64), {
      status: 201,
      headers: { ETag: `"${gist.version}"` },
    });
  }

  const match = /^\/gists\/([0-9a-f]+)(?:\/(\w+))?$/.exec(path);
  if (match !== null) {
    const [gist] = sql
      .exec<GistRow>("SELECT * FROM demo_gists WHERE id = ?", match[1]!)
      .toArray();
    if (gist === undefined) return notFound();
    const etag = `"${gist.version}"`;
    const version = match[2];

    if (version !== undefined) {
      const versions = sql
        .exec<{ version: string; files: string; committed_at: string }>(
          "SELECT * FROM demo_gist_versions WHERE gist_id = ? ORDER BY sequence DESC",
          gist.id
        )
        .toArray();
      if (version === "commits")
        return Response.json(
          versions.map((one) => ({
            version: one.version,
            committed_at: one.committed_at,
            change_status: {},
            url: "",
          }))
        );
      const found =
        version === gist.version
          ? gist
          : versions.find((one) => one.version === version);
      return found === undefined
        ? notFound()
        : Response.json(
            gistBody({ ...gist, version, files: found.files }, base64)
          );
    }
    if (request.method === "GET")
      return request.headers.get("If-None-Match") === etag
        ? new Response(null, { status: 304, headers: { ETag: etag } })
        : Response.json(gistBody(gist, base64), { headers: { ETag: etag } });
    if (request.method === "PATCH") {
      const next: GistRow = {
        ...gist,
        version: randomHex(20),
        description: body.description ?? gist.description,
        files: patched(gist.files, body.files),
      };
      save(sql, next);
      return Response.json(gistBody(next, base64), {
        headers: { ETag: `"${next.version}"` },
      });
    }
    if (request.method === "DELETE") {
      sql.exec("DELETE FROM demo_gists WHERE id = ?", gist.id);
      sql.exec("DELETE FROM demo_gist_versions WHERE gist_id = ?", gist.id);
      return new Response(null, { status: 204 });
    }
  }

  console.error(`[demo-github] 未対応の要求: ${request.method} ${path}`);
  return Response.json({ message: "Not Implemented" }, { status: 501 });
}
