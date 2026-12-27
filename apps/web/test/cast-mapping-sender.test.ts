import { defaultCastMapping, type CastMapping } from "@p5stage/shared";
import { beforeEach, describe, expect, it } from "vitest";

import type {
  MappingInput,
  MappingSummary,
  StoredMapping,
} from "../src/lib/cast/mappings";
import type { Answer } from "../src/scripts/cast/cast-api";
import { MappingSender } from "../src/scripts/cast/mapping-sender";

const SIZE = { width: 1920, height: 1080 };
const STAGE = "stage";
const plain = defaultCastMapping(SIZE, [SIZE]);
const cover: CastMapping = { ...plain, fit: "cover" };
const stretch: CastMapping = { ...plain, fit: "stretch" };

const input = (mapping: CastMapping): MappingInput => ({
  name: "正面",
  stageVersion: 1,
  stageShapeVersion: 1,
  mapping,
});

const refuse = (kind: "offline" | "conflict"): Answer<never> => ({
  ok: false,
  refusal: { kind, message: kind },
});

/** 届いた保存をためる相手。`line` が、次の要求の成り行きを決める。 */
class Server {
  readonly rows = new Map<string, StoredMapping>();
  /** `lost` は、届いたのに返事だけが落ちる。`down` は届きもしない。 */
  line: "up" | "lost" | "down" = "up";

  readonly ownMappings = () =>
    this.#answer(() => ({
      ok: true,
      value: [...this.rows.values()] as MappingSummary[],
    }));

  readonly mapping = (id: string) =>
    this.#answer(() => ({ ok: true, value: this.rows.get(id)! }));

  readonly createMapping = (stageId: string, sent: MappingInput) =>
    this.#answer(() =>
      this.write({
        ...sent,
        id: `m${this.rows.size + 1}`,
        stageId,
        ownerId: 1,
        owner: "alice",
        revision: 1,
        updatedAt: 0,
      })
    );

  readonly updateMapping = (id: string, revision: number, sent: MappingInput) =>
    this.#answer(() => {
      const row = this.rows.get(id)!;
      return row.revision === revision
        ? this.write({ ...row, ...sent, revision: revision + 1 })
        : refuse("conflict");
    });

  write(row: StoredMapping): Answer<StoredMapping> {
    this.rows.set(row.id, row);
    return { ok: true, value: row };
  }

  #answer<T>(act: () => Answer<T>): Promise<Answer<T>> {
    if (this.line === "down") return Promise.resolve(refuse("offline"));
    const answer = act();
    return Promise.resolve(this.line === "lost" ? refuse("offline") : answer);
  }
}

let server: Server;
let sender: MappingSender;

beforeEach(() => {
  server = new Server();
  sender = new MappingSender(server);
});

async function created(mapping = plain): Promise<StoredMapping> {
  const answer = await sender.send(STAGE, null, [], input(mapping));
  if (!answer.ok) throw new Error(answer.refusal.message);
  return answer.value;
}

describe("返事の届かなかった保存", () => {
  it("新規の保存が届いていたら、もう 1 つ作らずにそれを直す", async () => {
    server.line = "lost";
    expect((await sender.send(STAGE, null, [], input(cover))).ok).toBe(false);
    server.line = "up";
    expect(await sender.send(STAGE, null, [], input(stretch))).toMatchObject({
      ok: true,
      value: { id: "m1", revision: 2, mapping: stretch },
    });
    expect(server.rows.size).toBe(1);
  });

  it("新規の保存が届いていなければ作る。前からあるものは、同じ形でも使わない", async () => {
    const before = await created(cover);
    server.line = "down";
    await sender.send(STAGE, null, [before], input(cover));
    server.line = "up";
    expect(
      await sender.send(STAGE, null, [before], input(cover))
    ).toMatchObject({ ok: true, value: { id: "m2" } });
    expect(server.rows.get(before.id)).toEqual(before);
  });

  it("上書きが届いていたら、別の画面の変更とみなさずに続ける", async () => {
    const before = await created();
    server.line = "lost";
    await sender.send(STAGE, before, [before], input(cover));
    // 届いた後に、届かなかった分があっても見分ける。
    server.line = "down";
    await sender.send(STAGE, before, [before], input(plain));
    server.line = "up";
    expect(
      await sender.send(STAGE, before, [before], input(stretch))
    ).toMatchObject({ ok: true, value: { revision: 3, mapping: stretch } });
  });
});

describe("別の画面の変更", () => {
  it("上書きせずに断る。返事の届かなかった保存があっても同じ", async () => {
    const before = await created();
    server.write({ ...before, name: "別の画面", revision: 2 });
    const conflict = { ok: false, refusal: { kind: "conflict" } };
    expect(
      await sender.send(STAGE, before, [before], input(cover))
    ).toMatchObject(conflict);
    server.line = "down";
    await sender.send(STAGE, before, [before], input(cover));
    server.line = "up";
    expect(
      await sender.send(STAGE, before, [before], input(cover))
    ).toMatchObject(conflict);
    expect(server.rows.get(before.id)!.name).toBe("別の画面");
  });
});
