/**
 * ライブ中かどうかの判断 (#205 / ADR 0037)。
 *
 * Durable Object (`channel.ts`) は実物の WebSocket と alarm でしか動かず、境界を
 * 実地で試すには回線を抜いて分単位で待つしかない。ここで固定するのは、壊れても
 * **黙って一覧がずれるだけ**の判断 — 誰も気付かない種類の失敗。
 *
 * - ライブを選んだ作者が繋ぐと立ち、最後の 1 本が切れるか選択を取り消すと倒れる (複数タブ)。
 *   **作者が繋いだだけでは立たない** (#691 / ADR 0108)
 * - 生存確認が途絶えた接続はしきい値を超えたら失効し、ちょうどは生きている
 * - 限定公開・未保存・凍結した作品には立たない (立っていたら倒す)
 * - D1 に書くのは変わり目だけ
 */

import { describe, expect, it } from "vitest";

import {
  AUTHOR_CHANNEL_URL,
  PRESENCE_PING_SECONDS,
  EDIT_SEAL_IDLE_MINUTES,
  acceptsLiveFrames,
  authorChannelUrl,
  canAttend,
  canBroadcast,
  editSealIdleMs,
  isAuthorChannelRequest,
  isAuthorStale,
  lastSeenAt,
  planLiveSince,
  presenceTiming,
  readAuthorAttachment,
  readConnectedAt,
  readLiveFrameOffFrom,
  readOnAir,
  readStudioShareOffFrom,
  readWantsLive,
  showsLiveMark,
  splitAuthors,
  type LiveSubject,
} from "../src/lib/live/presence";
import { syncLiveSince } from "../src/lib/live/presence-store";

const REVISION = "e2e1111111111111111111111111111111111111";

/** ライブにできる作品。各テストはここから 1 か所だけ変える。 */
function subject(overrides: Partial<LiveSubject> = {}): LiveSubject {
  return {
    visibility: "public",
    currentRevision: REVISION,
    gistDeletedAt: null,
    liveSince: null,
    ...overrides,
  };
}

describe("作者の宛先", () => {
  it("Worker が書き換えた宛先だけを作者として受ける", () => {
    expect(isAuthorChannelRequest(AUTHOR_CHANNEL_URL)).toBe(true);
  });

  it("閲覧者用エンドポイントのパスは作者にならない (外から来た URL では名乗れない)", () => {
    expect(
      isAuthorChannelRequest(
        "https://p5stage.org/api/sketches/E2EPublicSketch0/live"
      )
    ).toBe(false);
    // 作者用エンドポイントそのもののパスも、DO の宛先とは違う。書き換えずに渡すと
    // 作者にならない。
    expect(
      isAuthorChannelRequest(
        "https://p5stage.org/api/sketches/E2EPublicSketch0/live/author"
      )
    ).toBe(false);
    // クエリやハッシュで名乗ろうとしても、見るのはパスだけ。
    expect(
      isAuthorChannelRequest("https://p5stage.org/live?path=/author#/author")
    ).toBe(false);
  });

  it("読めない URL は作者にしない", () => {
    expect(isAuthorChannelRequest("not a url")).toBe(false);
  });
});

describe("編集の回を区切る時間 (#679 / ADR 0108)", () => {
  it("既定は 30 分。E2E の上書き (秒) を通す", () => {
    expect(EDIT_SEAL_IDLE_MINUTES).toBe(30);
    expect(editSealIdleMs(undefined)).toBe(30 * 60 * 1000);
    expect(editSealIdleMs("5")).toBe(5_000);
  });

  it.each([["0"], ["-1"], [""], ["abc"], ["Infinity"]])(
    "書き損じ (%j) は既定へ倒す (0 を通すと保存のたびに区切る)",
    (value) => {
      expect(editSealIdleMs(value)).toBe(30 * 60 * 1000);
    }
  );
});

describe("在席まわりの時間", () => {
  it("既定は 30 秒ごとの生存確認・90 秒で失効・60 秒ごとに見に起きる", () => {
    const timing = presenceTiming(undefined);
    expect(timing.pingMs).toBe(PRESENCE_PING_SECONDS * 1000);
    expect(timing).toEqual({
      pingMs: 30_000,
      staleMs: 90_000,
      sweepMs: 60_000,
    });
  });

  it("E2E の上書きは 3 つの時間を組のまま縮める", () => {
    expect(presenceTiming("2")).toEqual({
      pingMs: 2_000,
      staleMs: 6_000,
      sweepMs: 4_000,
    });
    // 1 秒未満も通す (ミリ秒に丸める)。
    expect(presenceTiming("0.5").pingMs).toBe(500);
  });

  it("失効のしきい値は生存確認の間隔より長い (生きているエディタを落とさない)", () => {
    for (const value of [undefined, "2", "0.5", "120"]) {
      const timing = presenceTiming(value);
      expect(timing.staleMs).toBeGreaterThan(timing.pingMs);
      expect(timing.sweepMs).toBeGreaterThan(0);
    }
  });

  it.each([["0"], ["-1"], [""], ["  "], ["abc"], ["Infinity"], ["NaN"]])(
    "書き損じ (%j) は既定へ倒す",
    (value) => {
      expect(presenceTiming(value).pingMs).toBe(PRESENCE_PING_SECONDS * 1000);
    }
  );
});

describe("最後に生きていると分かった時刻", () => {
  it("繋いだ時刻と自動応答の時刻の新しい方", () => {
    expect(lastSeenAt(1_000, 5_000)).toBe(5_000);
    expect(lastSeenAt(5_000, 1_000)).toBe(5_000);
  });

  it("まだ生存確認を送っていない接続は、繋いだ時刻から数える", () => {
    expect(lastSeenAt(1_000, null)).toBe(1_000);
  });

  it("どちらも分からなければ 0 (= 必ず失効する側)", () => {
    expect(lastSeenAt(null, null)).toBe(0);
  });

  it("覚え書きから繋いだ時刻を読む。読めなければ null", () => {
    expect(readConnectedAt({ connectedAt: 1_234 })).toBe(1_234);
    expect(readConnectedAt(null)).toBeNull();
    expect(readConnectedAt(undefined)).toBeNull();
    expect(readConnectedAt("1234")).toBeNull();
    expect(readConnectedAt({ connectedAt: "1234" })).toBeNull();
    expect(readConnectedAt({ connectedAt: Number.NaN })).toBeNull();
  });
});

describe("失効の判定", () => {
  const STALE = 90_000;

  it("しきい値ちょうどは、まだ生きている", () => {
    expect(isAuthorStale(0, STALE, STALE)).toBe(false);
  });

  it("しきい値を 1 ミリ秒でも超えたら失効", () => {
    expect(isAuthorStale(0, STALE + 1, STALE)).toBe(true);
  });

  it("時計が巻き戻っても生きている側に倒れる", () => {
    expect(isAuthorStale(10_000, 5_000, STALE)).toBe(false);
  });

  it("1 本でも生きていれば作者はいる (複数タブ)", () => {
    const now = 1_000_000;
    const { fresh, stale } = splitAuthors(
      [
        { tab: "回線が切れた", seenAt: now - STALE - 1 },
        { tab: "開いている", seenAt: now - 1_000 },
      ],
      now,
      STALE
    );
    expect(fresh.map((author) => author.tab)).toEqual(["開いている"]);
    expect(stale.map((author) => author.tab)).toEqual(["回線が切れた"]);
  });

  it("全部が失効したら作者はいない", () => {
    const now = 1_000_000;
    const { fresh, stale } = splitAuthors(
      [{ seenAt: now - STALE - 1 }, { seenAt: 0 }],
      now,
      STALE
    );
    expect(fresh).toHaveLength(0);
    expect(stale).toHaveLength(2);
  });

  it("繋いだばかりで生存確認をまだ送っていない作者は生きている", () => {
    const now = 1_000_000;
    const { fresh } = splitAuthors(
      [{ seenAt: lastSeenAt(now, null) }],
      now,
      STALE
    );
    expect(fresh).toHaveLength(1);
  });
});

describe("在席できる作品 (#691)", () => {
  it("書き出し済みで凍結していなければ、公開範囲を問わず在席する", () => {
    expect(canAttend(subject())).toBe(true);
    expect(canAttend(subject({ visibility: "unlisted" }))).toBe(true);
  });

  it("一度も保存していない作品・凍結した作品には在席しない", () => {
    expect(canAttend(subject({ currentRevision: null }))).toBe(false);
    expect(canAttend(subject({ gistDeletedAt: 1 }))).toBe(false);
  });
});

describe("作者の接続の覚え書き (#691)", () => {
  it("ライブの選択と、突き合わせが書いたライブ中かを読む", () => {
    const attachment = { connectedAt: 1, wantsLive: true, onAir: true };
    expect(readWantsLive(attachment)).toBe(true);
    expect(readOnAir(attachment)).toBe(true);
    expect(readAuthorAttachment(attachment)).toEqual({
      connectedAt: 1,
      hidden: false,
      liveFrameOff: false,
      liveReactions: false,
      wantsLive: true,
      onAir: true,
      // 向きの無い覚え書き (#858 の前) は外へのライブとして読む。
      liveScope: "public",
      studioOnAir: false,
      studioAuto: false,
      studioShareOff: false,
      // 公開の段階の欄が無い覚え書き (#1182 の前) は、許されているものとして読む。
      mayLive: true,
      mayStudioLive: true,
    });
  });

  it("持っていない・形が違うなら選んでいない・ライブ中ではない側に倒す", () => {
    expect(readWantsLive({ connectedAt: 1 })).toBe(false);
    expect(readOnAir({ connectedAt: 1 })).toBe(false);
    expect(readWantsLive({ connectedAt: 1, wantsLive: "yes" })).toBe(false);
    // 繋いだ時刻が読めない覚え書きは、失効の側に倒れている (書き直しで化けさせない)。
    expect(readAuthorAttachment({ wantsLive: true })).toBeNull();
    expect(readWantsLive(null)).toBe(false);
  });
});

describe("ライブにできる作品", () => {
  it("公開・書き出し済み・凍結していない作品だけ", () => {
    expect(canBroadcast(subject())).toBe(true);
  });

  it("限定公開はライブにならない (一覧に出さないものにはフラグも立てない)", () => {
    expect(canBroadcast(subject({ visibility: "unlisted" }))).toBe(false);
  });

  it("一度も保存していない作品はライブにならない", () => {
    expect(canBroadcast(subject({ currentRevision: null }))).toBe(false);
  });

  it("凍結した作品はライブにならない", () => {
    expect(canBroadcast(subject({ gistDeletedAt: 1 }))).toBe(false);
  });
});

describe("ライブの印を出すか (showsLiveMark)", () => {
  it("フラグが立っている公開作品に出す", () => {
    expect(showsLiveMark(subject({ liveSince: 1_800_000_000_000 }))).toBe(true);
  });

  it("フラグが立っていなければ出さない", () => {
    expect(showsLiveMark(subject())).toBe(false);
  });

  it("時刻が 0 でも立っている (null だけが「ライブでない」)", () => {
    expect(showsLiveMark(subject({ liveSince: 0 }))).toBe(true);
  });

  it("フラグが残っていても、限定公開・未保存・凍結の作品には出さない", () => {
    // 立てる側が条件を持っているので本来は起きない。出す側でも同じ条件を見る。
    for (const overrides of [
      { visibility: "unlisted" as const },
      { currentRevision: null },
      { gistDeletedAt: 1 },
    ]) {
      expect(showsLiveMark(subject({ liveSince: 1, ...overrides }))).toBe(
        false
      );
    }
  });
});

describe("D1 への次の一手", () => {
  it("作者が繋ぐと立てる", () => {
    expect(planLiveSince(subject(), true)).toEqual({
      write: "start",
      live: true,
    });
  });

  it("既に立っていれば書かない (作者がいる間の周期的な起床)", () => {
    expect(planLiveSince(subject({ liveSince: 1 }), true)).toEqual({
      write: null,
      live: true,
    });
  });

  it("作者がいなくなったら倒す", () => {
    expect(planLiveSince(subject({ liveSince: 1 }), false)).toEqual({
      write: "end",
      live: false,
    });
  });

  it("作者がおらず倒れていれば何も書かない", () => {
    expect(planLiveSince(subject(), false)).toEqual({
      write: null,
      live: false,
    });
  });

  it.each([
    ["限定公開", { visibility: "unlisted" as const }],
    ["未保存", { currentRevision: null }],
    ["凍結", { gistDeletedAt: 1 }],
  ])("%s の作品は作者がいても立てない", (_label, overrides) => {
    expect(planLiveSince(subject(overrides), true)).toEqual({
      write: null,
      live: false,
    });
  });

  it.each([
    ["限定公開", { visibility: "unlisted" as const }],
    ["凍結", { gistDeletedAt: 1 }],
  ])(
    "%s へ変わった作品に立ったままのフラグは、作者がいても倒す",
    (_label, overrides) => {
      expect(
        planLiveSince(subject({ ...overrides, liveSince: 1 }), true)
      ).toEqual({ write: "end", live: false });
    }
  );

  it("行が無い作品には何も書かない", () => {
    expect(planLiveSince(null, true)).toEqual({ write: null, live: false });
  });

  it("繋ぐ → 2 つ目のタブ → 1 つ目が切れる → 最後が切れる、で書くのは 2 回", () => {
    // DO の突き合わせを、作者の数の移り変わりに沿って並べる。
    const authors = [1, 2, 1, 0];
    let liveSince: number | null = null;
    const writes: string[] = [];
    for (const count of authors) {
      const step = planLiveSince(subject({ liveSince }), count > 0);
      if (step.write === "start") liveSince = 1;
      if (step.write === "end") liveSince = null;
      if (step.write !== null) writes.push(step.write);
    }
    expect(writes).toEqual(["start", "end"]);
    expect(liveSince).toBeNull();
  });
});

/**
 * D1 の最小の偽物。発行された文を記録し、`first` / `run` の答えを差し替えられる。
 * 見るのは「どの文を発行したか」と「書いた結果をどう読んだか」だけ。
 */
class FakeD1 {
  readonly statements: { sql: string; binds: unknown[] }[] = [];

  constructor(
    private readonly row: Record<string, unknown> | null,
    private readonly changes = 1
  ) {}

  prepare(sql: string) {
    const statement = { sql, binds: [] as unknown[] };
    this.statements.push(statement);
    const bound = {
      first: () => Promise.resolve(this.row),
      run: () => Promise.resolve({ meta: { changes: this.changes } }),
    };
    return {
      bind: (...binds: unknown[]) => {
        statement.binds = binds;
        return bound;
      },
    };
  }

  get writes(): string[] {
    return this.statements
      .map((statement) => statement.sql)
      .filter((sql) => sql.trimStart().startsWith("UPDATE"));
  }
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    visibility: "public",
    current_revision: REVISION,
    gist_deleted_at: null,
    live_since: null,
    live_reactions: 0,
    ...overrides,
  };
}

describe("フラグの読み書き (syncLiveSince)", () => {
  const NOW = 1_700_000_000_000;

  /** 突き合わせた後にライブ中か。 */
  async function liveAfter(db: FakeD1, present: boolean): Promise<boolean> {
    return (await syncLiveSince(db as unknown as D1Database, "S", present, NOW))
      .live;
  }

  it("立てる文は公開範囲の条件を自分でも持つ (読んだ後に限定公開へ変わっても立たない)", async () => {
    const db = new FakeD1(row());
    expect(await liveAfter(db, true)).toBe(true);
    expect(db.writes).toHaveLength(1);
    const [update] = db.writes;
    expect(update).toContain("live_since IS NULL");
    expect(update).toContain("visibility = 'public'");
    expect(update).toContain("current_revision IS NOT NULL");
    expect(update).toContain("gist_deleted_at IS NULL");
    expect(update).toContain("deleted_at IS NULL");
    expect(db.statements.at(-1)?.binds).toEqual([NOW, "S"]);
  });

  it("立てる文が空振りしたら (隙間で出せなくなった) ライブ中ではない", async () => {
    const db = new FakeD1(row(), 0);
    expect(await liveAfter(db, true)).toBe(false);
  });

  it("作者がいる間の周期的な起床では読むだけで書かない", async () => {
    const db = new FakeD1(row({ live_since: NOW - 1 }));
    expect(await liveAfter(db, true)).toBe(true);
    expect(db.writes).toHaveLength(0);
  });

  it("作者がいなくなったら倒す", async () => {
    const db = new FakeD1(row({ live_since: NOW - 1 }));
    expect(await liveAfter(db, false)).toBe(false);
    expect(db.writes).toHaveLength(1);
    expect(db.writes[0]).toContain("live_since = NULL");
  });

  it("tombstone に残ったフラグも倒す (読むときに削除で絞らない)", async () => {
    const db = new FakeD1(
      row({ gist_deleted_at: NOW - 10, live_since: NOW - 1 })
    );
    expect(await liveAfter(db, true)).toBe(false);
    expect(db.statements[0]?.sql).not.toContain("deleted_at IS NULL");
    expect(db.writes).toHaveLength(1);
  });

  it("行が無ければ何も書かない", async () => {
    const db = new FakeD1(null);
    expect(await liveAfter(db, true)).toBe(false);
    expect(db.writes).toHaveLength(0);
  });

  it("在席できる作品かを同じ 1 行の読み取りで返す (#691)", async () => {
    const attend = async (overrides: Partial<ReturnType<typeof row>>) =>
      (
        await syncLiveSince(
          new FakeD1(row(overrides)) as unknown as D1Database,
          "S",
          false,
          NOW
        )
      ).attendable;
    expect(await attend({})).toBe(true);
    // 限定公開でも在席はする (ライブにはならない)。
    expect(await attend({ visibility: "unlisted" })).toBe(true);
    expect(await attend({ current_revision: null })).toBe(false);
    expect(await attend({ gist_deleted_at: NOW - 10 })).toBe(false);
    const gone = new FakeD1(null);
    expect(
      (await syncLiveSince(gone as unknown as D1Database, "S", false, NOW))
        .attendable
    ).toBe(false);
  });

  it("リアクションの受け付けの設定を同じ 1 行の読み取りで返す (#206)", async () => {
    // 作者がいる間の起床 (書かない) でも、作者が去った後 (倒す) でも読み直す。
    for (const present of [true, false]) {
      const on = new FakeD1(row({ live_since: NOW - 1, live_reactions: 1 }));
      expect(
        (await syncLiveSince(on as unknown as D1Database, "S", present, NOW))
          .liveReactions
      ).toBe(true);
      expect(
        on.statements.filter((s) => s.sql.includes("SELECT"))
      ).toHaveLength(1);
    }
    const off = new FakeD1(row({ live_reactions: 0 }));
    expect(
      (await syncLiveSince(off as unknown as D1Database, "S", true, NOW))
        .liveReactions
    ).toBe(false);
    // 行が無ければ受け付けない。
    const gone = new FakeD1(null);
    expect(
      (await syncLiveSince(gone as unknown as D1Database, "S", true, NOW))
        .liveReactions
    ).toBe(false);
  });
});

describe("作業中だけの画像を受け取るか (#919)", () => {
  const author = { connectedAt: 1 };
  const auto = { ...author, studioOnAir: true, studioAuto: true };
  const studio = { ...author, studioOnAir: true };
  const open = { ...author, onAir: true };

  it.each([
    ["作者がいない", [], false],
    ["作業中でない", [author], false],
    ["自動の回", [auto], true],
    ["選んだスタジオのライブ", [studio], true],
    ["公開のライブ", [open], true],
    [
      "どれかのタブが画像を止めた",
      [auto, { ...auto, liveFrameOff: true }],
      false,
    ],
    [
      "選んだライブでも、画像を止めれば止まる",
      [{ ...studio, liveFrameOff: true }],
      false,
    ],
    ["この回は見せない (自動)", [{ ...auto, studioShareOff: true }], false],
    [
      "この回は見せない (公開のライブ)",
      [{ ...open, studioShareOff: true }],
      false,
    ],
    [
      "この回は見せないの後に自分で選んだ",
      [{ ...studio, studioShareOff: true }],
      true,
    ],
    ["読めない覚え書きが混ざる", [auto, null], false],
  ])("%s", (_label, attachments, expected) => {
    expect(acceptsLiveFrames(attachments)).toBe(expected);
  });

  it("止めたことを接続の宛先に載せて読み戻せる (この回は見せないとは別)", () => {
    const url = authorChannelUrl(false, true);
    expect(readLiveFrameOffFrom(url)).toBe(true);
    expect(readStudioShareOffFrom(url)).toBe(false);
    expect(readLiveFrameOffFrom(authorChannelUrl(true))).toBe(false);
    expect(isAuthorChannelRequest(url)).toBe(true);
  });
});
