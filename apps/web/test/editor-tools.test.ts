import { expect, it, vi } from "vitest";
import { EditorTools, ToolSession } from "../src/scripts/editor/editor-tools";

it("別の道具に移ってから届いた本文や失敗は反映しない", async () => {
  const session = new ToolSession();
  const apply = vi.fn();
  const failed = vi.fn();
  const first = session.start(async () => apply, failed);
  const second = session.start(async () => {
    throw new Error();
  }, failed);
  const current = vi.fn();
  await session.start(async () => current, failed);
  await Promise.all([first, second]);
  expect(apply).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledTimes(1);
});

it("失敗後も開き直せる。50 往復しても開いている間だけ購読する", async () => {
  const session = new ToolSession();
  const failed = vi.fn();
  await session.start(async () => {
    throw new Error();
  }, failed);
  expect(failed).toHaveBeenCalledTimes(1);
  const source = new EventTarget();
  const update = vi.fn();
  for (let i = 0; i < 50; i++) {
    await session.start(
      async () => (signal) =>
        source.addEventListener("change", update, { signal }),
      failed
    );
    source.dispatchEvent(new Event("change"));
    session.stop();
    source.dispatchEvent(new Event("change"));
    expect(update).toHaveBeenCalledTimes(i + 1);
  }
});

vi.mock("../src/scripts/ui/frame", () => ({ drawFrame: vi.fn() }));

function fakeElement() {
  return Object.assign(new EventTarget(), {
    hidden: false,
    tabIndex: 0,
    dataset: {} as Record<string, string>,
    classList: { toggle: vi.fn() },
    attributes: new Map<string, string>(),
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    },
    removeAttribute(name: string) {
      this.attributes.delete(name);
    },
    toggleAttribute(name: string, on: boolean) {
      if (on) this.attributes.set(name, "");
      else this.attributes.delete(name);
    },
    querySelector: () => null,
    focus: vi.fn(),
  });
}

function setup() {
  const load = vi.fn<(signal: AbortSignal) => Promise<() => void>>(
    async () => () => {}
  );
  const panel = fakeElement();
  const opener = fakeElement();
  const close = fakeElement();
  const tabs = (["work", "view", "reference"] as const).map((key) => ({
    key,
    tab: fakeElement(),
    body: fakeElement(),
    reading: key === "reference",
    load: key === "reference" ? load : undefined,
  }));
  const as = (element: unknown) => element as HTMLElement;
  const tools = new EditorTools({
    panel: as(panel),
    opener: as(opener),
    close: as(close),
    tabs: tabs.map((tab) => ({ ...tab, tab: as(tab.tab), body: as(tab.body) })),
  });
  return { tools, panel, opener, close, tabs, load };
}

it("選んだタブの中身だけを見せ、閉じて開いても同じタブから続ける", () => {
  const { tools, panel, opener, close, tabs } = setup();
  expect(tabs.map((tab) => tab.body.hidden)).toEqual([false, true, true]);
  tabs[1]!.tab.dispatchEvent(new Event("click"));
  close.dispatchEvent(new Event("click"));
  expect(panel.hidden).toBe(true);
  expect(opener.focus).toHaveBeenCalledOnce();
  opener.dispatchEvent(new Event("click"));
  expect(opener.hidden).toBe(true);
  expect(close.focus).toHaveBeenCalledOnce();
  expect(tabs.map((tab) => tab.body.hidden)).toEqual([true, false, true]);
  expect(tabs.map((tab) => tab.tab.tabIndex)).toEqual([-1, 0, -1]);
  tools.select("work");
  expect(panel.dataset.tab).toBe("work");
});

it("矢印キーで隣のタブへ移り、端では反対の端へ回る", () => {
  const { panel, tabs } = setup();
  function press(index: number, key: string) {
    tabs[index]!.tab.dispatchEvent(
      Object.assign(new Event("keydown", { cancelable: true }), { key })
    );
  }
  press(0, "ArrowLeft");
  expect(panel.dataset.tab).toBe("reference");
  expect(tabs[2]!.tab.focus).toHaveBeenCalledOnce();
  press(2, "ArrowRight");
  expect(panel.dataset.tab).toBe("work");
  press(0, "End");
  expect(panel.dataset.tab).toBe("reference");
});

it("読み込むのはタブを見せている間だけで、離れるか閉じると止める", () => {
  const { tools, load } = setup();
  expect(load).not.toHaveBeenCalled();
  tools.select("reference");
  expect(load).toHaveBeenCalledOnce();
  tools.select("work");
  expect(load.mock.calls[0]![0].aborted).toBe(true);
  tools.hide();
  tools.select("reference");
  expect(load).toHaveBeenCalledOnce();
  tools.show();
  expect(load).toHaveBeenCalledTimes(2);
});
