/**
 * ライブのリアクション (#206 / ADR 0039)。
 *
 * Durable Object (`channel.ts`) は実物の WebSocket でしか動かないので、壊れても
 * **黙って誰かに名乗らせる・送らせすぎる**種類の判断をここで固定する。
 *
 * - 種類は一覧にあるものだけ (自由入力は通らない)
 * - 送り主は Worker が組み立てた宛先からだけ読む (クライアントは名乗れない)
 * - 送れるのはログインしていて、作者本人でなく、ライブにできる作品を見ている人だけ
 * - 頻度: 利用者ごとの間隔・作品全体の上限・違反の数
 * - 受け付けの設定は持ち主だけが書け、`updated_at` を動かさない (実際の SQLite で)
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  parseLiveMessage,
  reactionNotice,
  reactionsNotice,
} from "../src/lib/live/message";
import { setLiveReactions } from "../src/lib/live/presence-store";
import {
  CHANNEL_REACTIONS_PER_SECOND,
  REACTION_INTERVAL_MS,
  REACTION_KINDS,
  reactionKindView,
  REACTION_MAX_STRIKES,
  REACTION_STRIKE_WINDOW_MS,
  VIEWER_CHANNEL_URL,
  decideReaction,
  isReactionKind,
  parseReactionRequest,
  reactionRequest,
  reactionSenderFor,
  readReactionsToggle,
  readSenderAttachment,
  readViewerSender,
  recordStrike,
  safeAvatarUrl,
  viewerChannelUrl,
  type ReactionInput,
  type ReactionSender,
  type ReactionSubject,
} from "../src/lib/live/reactions";

const REVISION = "e2e1111111111111111111111111111111111111";
const NOW = 1_700_000_000_000;

const SENDER: ReactionSender = {
  userId: 20250813,
  login: "e2e-second",
  avatarUrl: "https://avatars.githubusercontent.com/u/1",
};

describe("種類の一覧", () => {
  it("一覧にある種類だけを通す", () => {
    for (const kind of REACTION_KINDS) {
      expect(isReactionKind(kind.id)).toBe(true);
    }
    expect(isReactionKind("poop")).toBe(false);
    // 絵文字そのものは種類ではない (通信に載せるのは名前)。
    expect(isReactionKind("👏")).toBe(false);
    expect(isReactionKind("")).toBe(false);
    expect(isReactionKind(null)).toBe(false);
    expect(isReactionKind({ id: "clap" })).toBe(false);
  });

  it("名前は重ならず、絵文字と読み上げの名前を持つ", () => {
    const ids = REACTION_KINDS.map((kind) => kind.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const kind of REACTION_KINDS) {
      expect(kind.emoji).not.toBe("");
      expect(reactionKindView(kind.id, "ja").label).not.toBe("");
    }
  });
});

describe("閲覧者の要求 (閲覧者 → DO)", () => {
  it("送った形をそのまま読める", () => {
    for (const kind of REACTION_KINDS) {
      expect(parseReactionRequest(reactionRequest(kind.id))).toBe(kind.id);
    }
  });

  it("一覧に無い種類・壊れた形は読まない", () => {
    expect(
      parseReactionRequest(JSON.stringify({ type: "react", kind: "poop" }))
    ).toBeNull();
    expect(
      parseReactionRequest(JSON.stringify({ type: "reaction", kind: "clap" }))
    ).toBeNull();
    expect(parseReactionRequest("{")).toBeNull();
    expect(parseReactionRequest("ping")).toBeNull();
    expect(parseReactionRequest(new ArrayBuffer(4))).toBeNull();
    expect(parseReactionRequest(JSON.stringify(["react", "clap"]))).toBeNull();
  });

  it("送り主を名乗る欄は読まない (種類だけが通る)", () => {
    expect(
      parseReactionRequest(
        JSON.stringify({ type: "react", kind: "clap", login: "someone-else" })
      )
    ).toBe("clap");
  });

  it("長すぎる受信は JSON として読まずに捨てる", () => {
    const padded = JSON.stringify({
      type: "react",
      kind: "clap",
      pad: "x".repeat(200),
    });
    expect(parseReactionRequest(padded)).toBeNull();
  });
});

describe("送り主の宛先 (Worker → DO)", () => {
  it("Worker が組み立てた宛先から送り主を読める", () => {
    expect(readViewerSender(viewerChannelUrl(SENDER))).toEqual(SENDER);
    expect(
      readViewerSender(viewerChannelUrl({ ...SENDER, avatarUrl: null }))
    ).toEqual({ ...SENDER, avatarUrl: null });
  });

  it("送り主が無ければ送れない接続になる", () => {
    expect(viewerChannelUrl(null)).toBe(VIEWER_CHANNEL_URL);
    expect(readViewerSender(viewerChannelUrl(null))).toBeNull();
  });

  it("閲覧者用エンドポイントの URL に付けたクエリでは名乗れない (パスが違う)", () => {
    expect(
      readViewerSender(
        "https://p5stage.org/api/sketches/S/live?user=1&login=mallory"
      )
    ).toBeNull();
    expect(
      readViewerSender(
        "https://sketch-channel.internal/author?user=1&login=mallory"
      )
    ).toBeNull();
  });

  it("壊れた送り主は読まない", () => {
    const base = new URL(VIEWER_CHANNEL_URL);
    for (const [user, login] of [
      ["abc", "x"],
      ["0", "x"],
      ["-1", "x"],
      ["1.5", "x"],
      ["1", ""],
    ] as const) {
      const url = new URL(base);
      url.searchParams.set("user", user);
      url.searchParams.set("login", login);
      expect(readViewerSender(url.href)).toBeNull();
    }
    expect(readViewerSender("not a url")).toBeNull();
  });

  it("覚え書きから送り主を読む (作者の接続の覚え書きは送り主にならない)", () => {
    expect(readSenderAttachment({ sender: SENDER })).toEqual(SENDER);
    expect(readSenderAttachment({ sender: null })).toBeNull();
    expect(readSenderAttachment({ connectedAt: NOW })).toBeNull();
    expect(readSenderAttachment(null)).toBeNull();
    expect(
      readSenderAttachment({ sender: { userId: "1", login: "x" } })
    ).toBeNull();
  });
});

describe("送り主を付ける相手 (reactionSenderFor)", () => {
  const OWNER = 7;
  function sketch(overrides: Partial<ReactionSubject> = {}): ReactionSubject {
    return {
      ownerId: OWNER,
      visibility: "public",
      currentRevision: REVISION,
      gistDeletedAt: null,
      ...overrides,
    };
  }
  const viewer = { id: SENDER.userId, login: SENDER.login, avatarUrl: null };

  it("ログインしている作者以外の人には付ける", () => {
    expect(reactionSenderFor(sketch(), viewer)).toEqual({
      userId: SENDER.userId,
      login: SENDER.login,
      avatarUrl: null,
    });
  });

  it("ログインしていない人・作者本人には付けない", () => {
    expect(reactionSenderFor(sketch(), null)).toBeNull();
    expect(reactionSenderFor(sketch(), { ...viewer, id: OWNER })).toBeNull();
  });

  it("ライブにできない作品 (限定公開・未保存・凍結) では付けない", () => {
    expect(
      reactionSenderFor(sketch({ visibility: "unlisted" }), viewer)
    ).toBeNull();
    expect(
      reactionSenderFor(sketch({ currentRevision: null }), viewer)
    ).toBeNull();
    expect(
      reactionSenderFor(sketch({ gistDeletedAt: NOW }), viewer)
    ).toBeNull();
  });
});

describe("通すか (decideReaction)", () => {
  function input(overrides: Partial<ReactionInput> = {}): ReactionInput {
    return {
      accepting: true,
      sender: SENDER,
      lastSentAt: undefined,
      channel: null,
      now: NOW,
      ...overrides,
    };
  }

  it("受け付け中で、間隔を守っていれば通す", () => {
    expect(decideReaction(input())).toEqual({
      kind: "relay",
      channel: { startedAt: NOW, count: 1 },
    });
  });

  it("受け付けていない間は捨て、違反に数える", () => {
    expect(decideReaction(input({ accepting: false }))).toEqual({
      kind: "drop",
      strike: true,
    });
  });

  it("送り主の無い接続 (未ログイン・作者) からは捨て、違反に数える", () => {
    expect(decideReaction(input({ sender: null }))).toEqual({
      kind: "drop",
      strike: true,
    });
  });

  it("同じ人は間隔を空けないと通らない。ちょうど空ければ通る", () => {
    expect(
      decideReaction(input({ lastSentAt: NOW - REACTION_INTERVAL_MS + 1 }))
    ).toEqual({ kind: "drop", strike: true });
    expect(
      decideReaction(input({ lastSentAt: NOW - REACTION_INTERVAL_MS })).kind
    ).toBe("relay");
  });

  it("連打しても 1 秒に 1 回しか通らない (通ったときだけ起点が進む)", () => {
    let lastSentAt: number | undefined;
    let channel: ReactionInput["channel"] = null;
    const relayed: number[] = [];
    // 100ms ごとに 3 秒送り続ける。
    for (let at = NOW; at < NOW + 3000; at += 100) {
      const decision = decideReaction(input({ lastSentAt, channel, now: at }));
      if (decision.kind === "relay") {
        lastSentAt = at;
        channel = decision.channel;
        relayed.push(at - NOW);
      }
    }
    expect(relayed).toEqual([0, 1000, 2000]);
  });

  it("作品全体の上限を超えた分は捨てるが、違反には数えない", () => {
    const full = { startedAt: NOW - 10, count: CHANNEL_REACTIONS_PER_SECOND };
    expect(decideReaction(input({ channel: full }))).toEqual({
      kind: "drop",
      strike: false,
    });
    // 窓が 1 秒過ぎれば数え直す。
    expect(
      decideReaction(input({ channel: { ...full, startedAt: NOW - 1000 } }))
    ).toEqual({ kind: "relay", channel: { startedAt: NOW, count: 1 } });
    // 上限の手前なら窓の中で数を進める。
    expect(
      decideReaction(
        input({
          channel: {
            startedAt: NOW - 10,
            count: CHANNEL_REACTIONS_PER_SECOND - 1,
          },
        })
      )
    ).toEqual({
      kind: "relay",
      channel: { startedAt: NOW - 10, count: CHANNEL_REACTIONS_PER_SECOND },
    });
  });
});

describe("違反の数 (recordStrike)", () => {
  it("窓の中で上限に届いたら閉じる。手前では閉じない", () => {
    let strikes: Parameters<typeof recordStrike>[0];
    const closes: boolean[] = [];
    for (let i = 0; i < REACTION_MAX_STRIKES; i += 1) {
      const result = recordStrike(strikes, NOW + i);
      strikes = result.strikes;
      closes.push(result.close);
    }
    expect(closes.slice(0, -1).every((close) => !close)).toBe(true);
    expect(closes.at(-1)).toBe(true);
  });

  it("窓を過ぎたら数え直す (普通に使っていて溜まらない)", () => {
    const old = { startedAt: NOW, count: REACTION_MAX_STRIKES - 1 };
    expect(recordStrike(old, NOW + REACTION_STRIKE_WINDOW_MS)).toEqual({
      strikes: { startedAt: NOW + REACTION_STRIKE_WINDOW_MS, count: 1 },
      close: false,
    });
    expect(recordStrike(old, NOW + REACTION_STRIKE_WINDOW_MS - 1).close).toBe(
      true
    );
  });
});

describe("配る知らせ (DO → 閲覧者・作者)", () => {
  it("受け付けの知らせを読める", () => {
    expect(parseLiveMessage(reactionsNotice(true, false))).toEqual({
      type: "reactions",
      accepting: true,
      canSend: false,
    });
    expect(
      parseLiveMessage(JSON.stringify({ type: "reactions", accepting: 1 }))
    ).toBeNull();
  });

  it("リアクションの知らせを読める。利用者 ID は配らない", () => {
    const text = reactionNotice("clap", SENDER);
    expect(JSON.parse(text)).not.toHaveProperty("from.userId");
    expect(parseLiveMessage(text)).toEqual({
      type: "reaction",
      kind: "clap",
      from: { login: SENDER.login, avatarUrl: SENDER.avatarUrl },
    });
  });

  it("一覧に無い種類・送り主の無い知らせは出さない", () => {
    expect(
      parseLiveMessage(
        JSON.stringify({ type: "reaction", kind: "poop", from: { login: "a" } })
      )
    ).toBeNull();
    expect(
      parseLiveMessage(JSON.stringify({ type: "reaction", kind: "clap" }))
    ).toBeNull();
    expect(
      parseLiveMessage(
        JSON.stringify({
          type: "reaction",
          kind: "clap",
          from: { login: "x".repeat(65) },
        })
      )
    ).toBeNull();
  });
});

describe("切り替えの本文 (readReactionsToggle)", () => {
  it("true / false だけを受ける", () => {
    expect(readReactionsToggle({ enabled: true })).toBe(true);
    expect(readReactionsToggle({ enabled: false })).toBe(false);
    expect(readReactionsToggle({ enabled: "true" })).toBeNull();
    expect(readReactionsToggle({ enabled: 1 })).toBeNull();
    expect(readReactionsToggle({})).toBeNull();
    expect(readReactionsToggle(null)).toBeNull();
  });
});

describe("アバターの URL (safeAvatarUrl)", () => {
  it("https と画像の data URL だけを通す", () => {
    expect(safeAvatarUrl(SENDER.avatarUrl)).toBe(SENDER.avatarUrl);
    expect(safeAvatarUrl("data:image/gif;base64,R0lGOD")).toBe(
      "data:image/gif;base64,R0lGOD"
    );
    expect(safeAvatarUrl("http://example.com/a.png")).toBeNull();
    expect(safeAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(safeAvatarUrl("data:text/html,<script>")).toBeNull();
    expect(safeAvatarUrl("not a url")).toBeNull();
    expect(safeAvatarUrl(null)).toBeNull();
  });
});

/**
 * 受け付けの設定の書き込み。持ち主の条件・tombstone・`updated_at` を動かさないことは
 * SQL の中にある性質なので、実際のマイグレーションを当てた SQLite で確かめる
 * (`live-sketches.test.ts` と同じ作法)。
 */
describe("受け付けの書き込み (setLiveReactions)", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const OWNER = 7;
  const OTHER = 8;
  let sqlite: DatabaseSync;
  let db: D1Database;

  function asD1(target: DatabaseSync): D1Database {
    const statement = (sql: string, args: SQLInputValue[]) => ({
      bind: (...next: SQLInputValue[]) => statement(sql, next),
      first: () => Promise.resolve(target.prepare(sql).get(...args) ?? null),
    });
    return {
      prepare: (sql: string) => statement(sql, []),
    } as unknown as D1Database;
  }

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    db = asD1(sqlite);
    for (const name of readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (${OWNER}, 'author', NULL, 0, 0), (${OTHER}, 'other', NULL, 0, 0)`
    );
  });

  function insert(
    id: string,
    overrides: { visibility?: string; deletedAt?: number | null } = {}
  ): void {
    sqlite
      .prepare(
        `INSERT INTO sketches
           (id, owner_id, gist_id, title, visibility, created_at, updated_at,
            current_revision, deleted_at)
         VALUES (?, ?, ?, ?, ?, 0, 5, ?, ?)`
      )
      .run(
        id,
        OWNER,
        `gist-${id}`,
        id,
        overrides.visibility ?? "public",
        REVISION,
        overrides.deletedAt ?? null
      );
  }

  function stored(id: string): { live_reactions: number; updated_at: number } {
    return sqlite
      .prepare("SELECT live_reactions, updated_at FROM sketches WHERE id = ?")
      .get(id) as { live_reactions: number; updated_at: number };
  }

  it("新しい作品は受け付けていない (既定はオフ)", () => {
    insert("a");
    expect(stored("a").live_reactions).toBe(0);
  });

  it("持ち主は切り替えられ、updated_at は動かない", async () => {
    insert("a");
    expect(await setLiveReactions(db, "a", OWNER, true)).toEqual({
      broadcastable: true,
    });
    expect(stored("a")).toEqual({ live_reactions: 1, updated_at: 5 });
    // 同じ値をもう一度書いても通る (冪等)。
    expect(await setLiveReactions(db, "a", OWNER, true)).not.toBeNull();
    expect(await setLiveReactions(db, "a", OWNER, false)).not.toBeNull();
    expect(stored("a").live_reactions).toBe(0);
  });

  it("持ち主でない・無い・削除した作品は書けない", async () => {
    insert("a");
    insert("gone", { deletedAt: 1 });
    expect(await setLiveReactions(db, "a", OTHER, true)).toBeNull();
    expect(stored("a").live_reactions).toBe(0);
    expect(await setLiveReactions(db, "missing", OWNER, true)).toBeNull();
    expect(await setLiveReactions(db, "gone", OWNER, true)).toBeNull();
    expect(stored("gone").live_reactions).toBe(0);
  });

  it("限定公開の作品にも書けるが、チャネルへ知らせる要は無い", async () => {
    insert("u", { visibility: "unlisted" });
    expect(await setLiveReactions(db, "u", OWNER, true)).toEqual({
      broadcastable: false,
    });
    expect(stored("u").live_reactions).toBe(1);
  });

  it("0 と 1 のほかは入らない (CHECK)", () => {
    insert("a");
    expect(() =>
      sqlite.exec("UPDATE sketches SET live_reactions = 2 WHERE id = 'a'")
    ).toThrow();
  });
});
