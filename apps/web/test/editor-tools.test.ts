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

it("三つ目の道具も入口と本文、閉じるボタンの登録だけで切り替えられる", () => {
  const tools = new EditorTools();
  function register() {
    function element() {
      return Object.assign(new EventTarget(), {
        hidden: false,
        focus: vi.fn(),
      }) as unknown as HTMLElement;
    }
    const tool = {
      panel: element(),
      opener: element(),
      body: element(),
      close: element(),
    };
    tool.panel.hidden = true;
    tools.register(tool);
    return tool;
  }
  const settings = register();
  const reference = register();
  const shortcuts = register();
  const all = [settings, reference, shortcuts];
  for (const selected of all) {
    selected.opener.dispatchEvent(new Event("click"));
    expect(all.filter((t) => !t.panel.hidden)).toEqual([selected]);
    expect(selected.opener.hidden).toBe(true);
    expect(selected.close.focus).toHaveBeenCalledOnce();
  }
  shortcuts.close.dispatchEvent(new Event("click"));
  expect(all.every((t) => t.panel.hidden && !t.opener.hidden)).toBe(true);
  expect(shortcuts.opener.focus).toHaveBeenCalledOnce();
});
