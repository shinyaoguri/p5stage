/** コレクションの作品を順に映す扱い (#1437 / ADR 1437)。 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StartResult } from "../src/scripts/cast/performance";
import { Playlist } from "../src/scripts/cast/playlist";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** `answers` に無い作品は映せる。 */
function setUp(
  ids: string,
  { seconds = {}, closed = "" }: { seconds?: object; closed?: string } = {}
) {
  const answers = new Map<string, StartResult | Promise<StartResult>>();
  const asked: string[] = [];
  let showing = "";
  const list = new Playlist(
    [...ids].map((id) => ({
      id,
      title: id,
      author: "mika",
      visibility: "public",
      own: false,
      seconds: (seconds as Record<string, number>)[id] ?? 10,
      performable: !closed.includes(id),
    })),
    async (id) => {
      asked.push(id);
      const result = await (answers.get(id) ?? "shown");
      if (result === "shown") showing = id;
      return result;
    },
    () => showing !== "",
    () => undefined
  );
  const pass = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);
  return { list, answers, asked, pass, shown: () => showing };
}

describe("順に映す", () => {
  it("作品ごとの長さで替わり、終わりまで行ったら先頭へ戻る", async () => {
    const { list, pass, shown } = setUp("abc", { seconds: { b: 30 } });
    list.play();
    await pass(0);
    expect(shown()).toBe("a");
    await pass(10);
    expect(shown()).toBe("b");
    await pass(29);
    expect(shown()).toBe("b");
    await pass(1);
    expect(shown()).toBe("c");
    await pass(10);
    expect(shown()).toBe("a");
    expect(list.index).toBe(0);
  });

  it("選んでおいた作品から映し始め、その続きへ進む (#1563)", async () => {
    const { list, asked, pass } = setUp("abc", { seconds: { b: 30 } });
    list.cue("b");
    expect(list.index).toBe(-1);
    list.play();
    await pass(29);
    expect(asked).toEqual(["b"]);
    await pass(1);
    expect(asked).toEqual(["b", "c"]);
  });

  it("手で替えたら、その作品から数え直す。一時停止中は替わらない", async () => {
    const { list, pass, shown } = setUp("abc");
    list.play();
    await pass(9);
    await list.step(-1);
    expect(shown()).toBe("c");
    await pass(9);
    expect(shown()).toBe("c");
    list.pause();
    await pass(60);
    expect(shown()).toBe("c");
    await list.step(1);
    expect(shown()).toBe("a");
    list.play();
    await pass(10);
    expect(shown()).toBe("b");
  });

  it("映せない作品は、開いたときに分かっていても直前に断られても飛ばす", async () => {
    const { list, answers, asked, shown } = setUp("abcd", { closed: "b" });
    answers.set("c", "work");
    await list.jump("a");
    await list.step(1);
    expect(shown()).toBe("d");
    expect(asked).toEqual(["a", "c", "d"]);
    await list.step(-1);
    expect(shown()).toBe("a");
  });

  it("ほかに映せるものが無ければ、今の映像を始め直さずに続け、次の番にまた試す", async () => {
    const { list, answers, asked, pass, shown } = setUp("ab");
    answers.set("b", "work");
    list.play();
    await pass(10);
    expect(asked).toEqual(["a", "b"]);
    expect(shown()).toBe("a");
    answers.delete("b");
    await pass(10);
    expect(shown()).toBe("b");
  });

  it("通信できなければ飛ばさず、次の番に同じ作品をやり直す", async () => {
    const { list, answers, asked, pass, shown } = setUp("abc");
    list.play();
    await pass(0);
    answers.set("b", "offline");
    await pass(10);
    expect(asked).toEqual(["a", "b"]);
    answers.delete("b");
    await pass(10);
    expect(shown()).toBe("b");
  });

  it("用意が長さより長くかかっても、途中で次へ替えない", async () => {
    const { list, answers, asked, pass, shown } = setUp("abc");
    let ready: (result: StartResult) => void = () => undefined;
    answers.set("b", new Promise((resolve) => (ready = resolve)));
    list.play();
    await pass(35);
    expect(asked).toEqual(["a", "b"]);
    ready("shown");
    await pass(9);
    expect(shown()).toBe("b");
    await pass(1);
    expect(shown()).toBe("c");
  });

  it("終えたら替わらず、待っていた答えも使わない。次は続きから", async () => {
    const { list, answers, asked, pass } = setUp("abc");
    list.play();
    await pass(10);
    let ready: (result: StartResult) => void = () => undefined;
    answers.set("c", new Promise((resolve) => (ready = resolve)));
    void list.step(1);
    list.stop();
    ready("work");
    await pass(60);
    expect(asked).toEqual(["a", "b", "c"]);
    expect(list.state).toBe("off");
    expect(list.index).toBe(1);
  });

  it("選んだ作品が映せなくても、代わりは映さない。全部だめなら始めない", async () => {
    const { list, answers, asked } = setUp("abc");
    answers.set("b", "work");
    await list.jump("b");
    expect(asked).toEqual(["b"]);
    const none = setUp("ab", { closed: "ab" });
    none.list.play();
    expect(none.list.state).toBe("off");
    expect(none.asked).toEqual([]);
  });
});
