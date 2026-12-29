import { environmentOrigins, type Environment } from "@p5stage/shared";
import { beforeEach, expect, it, vi } from "vitest";

import {
  blockUnreleasedRequest,
  clientSecretName,
} from "../src/lib/http/environment";
import {
  canUseOperation,
  canUseOperationAs,
  castOffered,
  editorCustomizationOffered,
  onlyInBeta,
  variesByViewer,
  type Operation,
} from "../src/lib/release/access";
import { betaOnlyPage } from "../src/lib/release/beta-only";
import { devGate } from "../src/lib/release/dev-gate";
import * as stages from "../src/lib/release/stages";
import { currentSession } from "../src/lib/session/context";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
} from "../src/lib/session/cookie";
import { deriveTokenKey } from "../src/lib/session/crypto";
import { createSession, type ActiveSession } from "../src/lib/session/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));

function user(id: number): ActiveSession {
  return { user: { id, login: "test", avatarUrl: null }, token: "dummy" };
}
const developer = user(12);
const author = user(34);
function setup(name: Environment) {
  for (const key of Object.keys(env)) delete env[key];
  const origins = environmentOrigins(name);
  Object.assign(env, origins, {
    GITHUB_CLIENT_ID: "test-client",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
    ADMIN_GITHUB_IDS: "34",
  });
  if (name !== "production") {
    env.P5STAGE_ENVIRONMENT = name;
    env[clientSecretName(name)] = "dummy";
  }
  if (name === "dev") env.DEVELOPER_GITHUB_IDS = "11, 12";
  return new Request(origins.PUBLIC_WEB_ORIGIN + "/stages");
}
const view = { kind: "stage.view" } as const;
const writes = [
  { kind: "stage.create" },
  { kind: "stage.copy" },
  { kind: "stage.edit", ownerId: 12 },
  { kind: "stage.save", ownerId: 12 },
  { kind: "stage.uploadModel" },
] as const;
beforeEach(() => vi.restoreAllMocks());

it("同じ URL でもセッションの本人・期限によって Dev の判定が変わる", async () => {
  const req = setup("dev");
  const db = migratedSqlite();
  try {
    env.DB = asD1(db);
    const key = await deriveTokenKey("dummy");
    const now = 1000;
    async function login(id: number) {
      const raw = await createSession(
        env.DB as D1Database,
        key,
        { id, login: "user" + id, avatarUrl: null },
        "dummy",
        now
      );
      return new Request(req.url, {
        headers: { cookie: SESSION_COOKIE + "=" + raw },
      });
    }
    const a = await login(12);
    const b = await login(34);
    async function allowed(r: Request, at: number) {
      return canUseOperation(r, await currentSession(r, at), view);
    }
    expect(await allowed(a, now)).toBe(true);
    expect(await allowed(b, now)).toBe(false);
    expect(await allowed(req, now)).toBe(false);
    expect(await allowed(a, now + SESSION_MAX_AGE_SECONDS * 1000 + 1)).toBe(
      false
    );
  } finally {
    db.close();
  }
});

it.each(["beta", "production"] as const)(
  "制作を提供している %s は参加登録不要。公開分は匿名で閲覧でき、制作にはログインが要る",
  (name) => {
    vi.spyOn(stages, "phaseOf").mockReturnValue("production");
    const req = setup(name);
    expect(canUseOperation(req, null, view)).toBe(true);
    for (const op of writes) {
      expect(canUseOperation(req, null, op)).toBe(false);
      expect(canUseOperation(req, developer, op)).toBe(true);
      expect(canUseOperation(req, author, op)).toBe(!("ownerId" in op));
    }
  }
);

it("Dev は数値 ID で指定した開発者に限る。管理者・同じ login・直前の判定を引き継がない", () => {
  const req = setup("dev");
  expect(canUseOperation(req, developer, view)).toBe(true);
  expect(canUseOperation(req, null, view)).toBe(false);
  expect(canUseOperation(req, author, view)).toBe(false);
  for (const op of writes) expect(canUseOperation(req, author, op)).toBe(false);
  for (const ids of [
    undefined,
    "",
    "012",
    "12x",
    "12, typo",
    "12,0",
    "12,999999999999999999",
    12,
  ]) {
    env.DEVELOPER_GITHUB_IDS = ids;
    expect(canUseOperation(req, developer, view)).toBe(false);
  }
});

it.each([
  ["dev", [true, true, true]],
  ["beta", [false, true, true]],
  ["production", [false, false, true]],
] as const)("%s と3段階の組み合わせを検査する", (name, allowed) => {
  const req = setup(name);
  const phase = vi.spyOn(stages, "phaseOf");
  for (const [i, stage] of (["dev", "beta", "production"] as const).entries()) {
    phase.mockReturnValue(stage);
    expect(canUseOperation(req, developer, view)).toBe(allowed[i]);
    for (const op of writes)
      expect(canUseOperation(req, developer, op)).toBe(allowed[i]);
  }
  phase.mockReturnValue("unknown" as Environment);
  expect(canUseOperation(req, developer, view)).toBe(false);
});

it("制作の段階を戻しても公開模型と本人の退避は独立し、開発者も本番で制作できない", () => {
  const req = setup("production");
  env.DEVELOPER_GITHUB_IDS = "12";
  vi.spyOn(stages, "phaseOf").mockImplementation((feature) =>
    feature === "stageEditing" ? "beta" : "production"
  );
  expect(canUseOperation(req, null, view)).toBe(true);
  for (const op of writes)
    expect(canUseOperation(req, developer, op)).toBe(false);
  expect(
    canUseOperation(req, developer, { kind: "own.export", ownerId: 12 })
  ).toBe(true);
});

it("Dev の指定解除後は自作の閲覧と退避だけ。未認証・別人・書き込みは拒む", () => {
  const req = setup("dev");
  expect(canUseOperation(req, developer, writes[0])).toBe(true);
  env.DEVELOPER_GITHUB_IDS = "34";
  for (const op of [view, ...writes])
    expect(canUseOperation(req, developer, op)).toBe(false);
  for (const kind of ["own.view", "own.export"] as const) {
    const op = { kind, ownerId: 12 };
    expect(canUseOperation(req, developer, op)).toBe(true);
    expect(canUseOperation(req, null, op)).toBe(false);
    expect(canUseOperation(req, developer, { kind, ownerId: 34 })).toBe(false);
    expect(
      canUseOperation(new Request(req.url, { method: "POST" }), developer, op)
    ).toBe(false);
  }
});

it("環境、接続先、認証設定と操作を照合し、不明なものを開かない", () => {
  const req = setup("dev");
  const fake = new Request(req.url + "?environment=beta&user=12", {
    headers: {
      "X-P5stage-Environment": "production",
      "X-Forwarded-Host": "beta.p5stage.org",
    },
  });
  expect(canUseOperation(fake, author, view)).toBe(false);
  expect(
    canUseOperation(req, developer, {
      kind: "toString",
    } as unknown as Operation)
  ).toBe(false);
  for (const url of [
    "https://beta.p5stage.org",
    "https://p5stage.org",
    "https://cast-dev.p5stage.org",
    "http://dev.p5stage.org",
  ]) {
    expect(canUseOperation(new Request(url), developer, view)).toBe(false);
    expect(
      canUseOperation(new Request(url), developer, {
        kind: "own.export",
        ownerId: 12,
      })
    ).toBe(false);
  }
  for (const invalid of [
    { P5STAGE_ENVIRONMENT: "invalid" },
    { P5STAGE_ENVIRONMENT: undefined },
    { PUBLIC_PREVIEW_ORIGIN: "https://preview.p5stage.org" },
    { DEV_GITHUB_CLIENT_SECRET: "" },
  ]) {
    setup("dev");
    Object.assign(env, invalid);
    expect(canUseOperation(req, developer, view)).toBe(false);
    expect(
      canUseOperation(req, developer, { kind: "own.view", ownerId: 12 })
    ).toBe(false);
  }
});

it("共通判定が通っても、開放する前の Beta の入口の制限を外さない", async () => {
  const req = setup("beta");
  expect(canUseOperation(req, developer, view)).toBe(true);
  expect(blockUnreleasedRequest(req, env)).toBeNull();
  expect((await devGate(req, env))?.status).toBe(403);
});

it("Dev の接続先の照合だけでは誰も通さず、開発者の判定が続く", async () => {
  const req = setup("dev");
  expect(blockUnreleasedRequest(req, env)).toBeNull();
  expect((await devGate(req, env))?.status).toBe(403);
});

const studioOps = [
  { kind: "studio.view" },
  { kind: "studio.participate" },
  { kind: "studio.close" },
  { kind: "studio.create" },
  { kind: "studio.host" },
] as const;
const hostingKinds: readonly string[] = ["studio.create", "studio.host"];

it.each(["dev", "beta", "production"] as const)(
  "スタジオは %s で、参加と主催の段階を分けて判定する",
  (name) => {
    const req = setup(name);
    const order = ["dev", "beta", "production"] as const;
    const opens = (stage: Environment) =>
      order.indexOf(stage) >= order.indexOf(name);
    const phase = vi.spyOn(stages, "phaseOf");
    for (const participation of order)
      for (const hosting of order) {
        phase.mockImplementation((feature) =>
          feature === "studioParticipation"
            ? participation
            : feature === "studioHosting"
              ? hosting
              : "production"
        );
        for (const op of studioOps) {
          const expected =
            opens(participation) &&
            (!hostingKinds.includes(op.kind) || opens(hosting));
          expect(canUseOperation(req, developer, op)).toBe(expected);
          // 未ログインで使えるのは閲覧だけ。Dev は指定した開発者に限る。
          expect(canUseOperation(req, null, op)).toBe(
            expected && op.kind === "studio.view" && name !== "dev"
          );
          expect(canUseOperation(req, author, op)).toBe(
            expected && name !== "dev"
          );
        }
      }
    phase.mockReturnValue("unknown" as Environment);
    for (const op of studioOps)
      expect(canUseOperation(req, developer, op)).toBe(false);
  }
);

it.each(["dev", "beta", "production"] as const)(
  "ライブは %s で、視聴と配信の段階を分けて判定する。配信には両方が要る",
  (name) => {
    const req = setup(name);
    const watch = { kind: "live.view" } as const;
    const broadcast = { kind: "live.broadcast" } as const;
    const order = ["dev", "beta", "production"] as const;
    const opens = (stage: Environment) =>
      order.indexOf(stage) >= order.indexOf(name);
    const phase = vi.spyOn(stages, "phaseOf");
    for (const viewing of order)
      for (const broadcasting of order) {
        phase.mockImplementation((feature) =>
          feature === "liveViewing"
            ? viewing
            : feature === "liveBroadcasting"
              ? broadcasting
              : "production"
        );
        const starts = opens(viewing) && opens(broadcasting);
        expect(canUseOperation(req, developer, watch)).toBe(opens(viewing));
        expect(canUseOperation(req, developer, broadcast)).toBe(starts);
        // Dev は指定した開発者に限る。未ログインで使えるのは視聴だけ。
        const others = name !== "dev";
        expect(canUseOperation(req, author, watch)).toBe(
          others && opens(viewing)
        );
        expect(canUseOperation(req, author, broadcast)).toBe(others && starts);
        expect(canUseOperation(req, null, watch)).toBe(
          others && opens(viewing)
        );
        expect(canUseOperation(req, null, broadcast)).toBe(false);
        // 要求を持たない Durable Object からも同じ答えになる。
        expect(canUseOperationAs(12, broadcast)).toBe(starts);
        expect(canUseOperationAs(34, broadcast)).toBe(others && starts);
      }
    phase.mockReturnValue("unknown" as Environment);
    expect(canUseOperation(req, developer, watch)).toBe(false);
    expect(canUseOperation(req, developer, broadcast)).toBe(false);
  }
);

it("要求を持たない判定は、設定や利用者が確かでなければ開かない", () => {
  const broadcast = { kind: "live.broadcast" } as const;
  vi.spyOn(stages, "phaseOf").mockReturnValue("production");
  setup("production");
  expect(canUseOperationAs(12, broadcast)).toBe(true);
  for (const id of [0, -1, 1.5, Number.NaN])
    expect(canUseOperationAs(id, broadcast)).toBe(false);
  for (const origin of [undefined, "", "p5stage.org", "https://example.com"]) {
    env.PUBLIC_WEB_ORIGIN = origin;
    expect(canUseOperationAs(12, broadcast)).toBe(false);
  }
});

it.each(["dev", "beta", "production"] as const)(
  "Cast の上演は %s で、模型の閲覧と独立に判定する。始めるにはログインが要る",
  (name) => {
    const req = setup(name);
    const perform = { kind: "cast.perform" } as const;
    const order = ["dev", "beta", "production"] as const;
    const phase = vi.spyOn(stages, "phaseOf");
    for (const casting of order)
      for (const viewing of order) {
        phase.mockImplementation((feature) =>
          feature === "castPerforming"
            ? casting
            : feature === "stageViewing"
              ? viewing
              : "production"
        );
        const opens = order.indexOf(casting) >= order.indexOf(name);
        expect(castOffered(req)).toBe(opens);
        expect(canUseOperation(req, developer, perform)).toBe(opens);
        // Dev は指定した開発者に限る。
        expect(canUseOperation(req, author, perform)).toBe(
          opens && name !== "dev"
        );
        expect(canUseOperation(req, null, perform)).toBe(false);
        // 見るだけならログインは要らない (#1114)。
        expect(canUseOperation(req, null, { kind: "cast.view" })).toBe(
          opens && name !== "dev"
        );
        expect(canUseOperation(req, developer, view)).toBe(
          order.indexOf(viewing) >= order.indexOf(name)
        );
      }
    phase.mockReturnValue("unknown" as Environment);
    expect(castOffered(req)).toBe(false);
    expect(canUseOperation(req, developer, perform)).toBe(false);
  }
);

/** 本番に置くのはスケッチを書いて共有する部分だけで、ほかは Beta に置く (#1168)。 */
const BETA_ONLY = [
  "stageViewing",
  "stageEditing",
  "studioParticipation",
  "studioHosting",
  "liveViewing",
  "liveBroadcasting",
  "castPerforming",
  "personalCollections",
  "followNotices",
  "editorCustomization",
  "revisionNotes",
] as const;

it("一般公開では、書いて共有する部分のほかを Beta だけで出す (#1168)", () => {
  for (const feature of BETA_ONLY)
    expect(stages.phaseOf(feature), feature).toBe("beta");
});

it.each([
  ["dev", true, false],
  ["beta", true, false],
  ["production", false, true],
] as const)(
  "%s では、Beta だけの機能を出すか・Beta へ案内するかを環境だけで決める",
  (name, shown, guided) => {
    const req = setup(name);
    expect(editorCustomizationOffered(req)).toBe(shown);
    expect(onlyInBeta(req, "studioParticipation")).toBe(guided);
    // 本番にも出ている機能では案内しない。
    expect(onlyInBeta(req, "englishDefault")).toBe(false);
    // 人によって変わるのは名簿を見る Dev だけ。ほかは共有キャッシュに載せられる。
    expect(variesByViewer(req)).toBe(name === "dev");
  }
);

it("環境を確かめられない要求は、共有キャッシュに載せない側に倒す", () => {
  setup("production");
  expect(variesByViewer(new Request("https://example.com/"))).toBe(true);
});

it.each([
  ["/studios", true],
  ["/studios/abc/collections/x", true],
  ["/studios/abc/join/token", true],
  ["/explore/studios", true],
  ["/stages/abc", true],
  ["/@user/collections/x", true],
  ["/following", true],
  ["/explore", false],
  ["/@user", false],
  ["/@user/abc", false],
  ["/studiosx", false],
])("Beta への案内は、本番の %s で %s", (pathname, guided) => {
  expect(betaOnlyPage(setup("production"), pathname)).toBe(guided);
  expect(betaOnlyPage(setup("beta"), pathname)).toBe(false);
});
