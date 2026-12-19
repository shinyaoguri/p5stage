import { DEFAULT_SKETCH_FILES, ENTRY_FILE } from "@p5stage/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { GLOBAL_TYPES } from "../src/scripts/editor/reference-data";
import {
  followReference,
  type Editor,
  type Models,
} from "../src/scripts/editor/reference-follow";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("../src/scripts/editor/monaco", () => ({
  getJavaScriptWorker: async () => async () => ({
    getDefinitionAtPosition: lookup,
  }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  lookup.mockReset();
  lookup.mockResolvedValue([{ fileName: GLOBAL_TYPES }]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function start() {
  let line = "sin(1)";
  let composing = false;
  const events = new EventTarget();
  const listen = (name: string) => (listener: () => void) => {
    events.addEventListener(name, listener);
    return { dispose: () => events.removeEventListener(name, listener) };
  };
  const model = {
    getLanguageId: () => "javascript",
    getWordAtPosition: () => ({ endColumn: 4 }),
    getLineContent: () => line,
    getOffsetAt: () => 0,
    uri: "inmemory://sketch/sketch.js",
    isDisposed: () => false,
    getVersionId: () => 1,
  };
  const models = new Map<string, unknown>([
    ["sketch.js", model],
    [
      ENTRY_FILE,
      {
        getLanguageId: () => "html",
        getValue: () => DEFAULT_SKETCH_FILES[ENTRY_FILE],
      },
    ],
  ]) as Models;
  const editor = {
    getModel: () => model,
    getPosition: () => ({ lineNumber: 1, column: 2 }),
    get inComposition() {
      return composing;
    },
    onDidChangeCursorPosition: listen("move"),
    onDidChangeModel: listen("switch"),
    onDidChangeModelContent: listen("change"),
    onDidCompositionStart: listen("start"),
    onDidCompositionEnd: listen("end"),
  } as unknown as Editor;
  const show = vi.fn();
  const control = followReference(
    editor,
    models,
    new Set(["sin", "cos"]),
    show
  );
  return {
    show,
    control,
    emit(type: string, code = line) {
      line = code;
      if (type === "start") composing = true;
      if (type === "end") composing = false;
      events.dispatchEvent(new Event(type));
    },
  };
}

it("変換中は照会せず、確定後に限る。固定や閉じる操作で購読を外す", async () => {
  const { show, control, emit } = start();
  emit("start");
  emit("move");
  await vi.runAllTimersAsync();
  expect(lookup).not.toHaveBeenCalled();
  emit("end");
  await vi.runAllTimersAsync();
  expect(show).toHaveBeenCalledWith("sin");
  control.dispose();
  emit("move", "cos(1)");
  await vi.runAllTimersAsync();
  expect(lookup).toHaveBeenCalledTimes(1);
});

it.each(["switch", "start", "dispose", "manual"])(
  "%s の後に届いた応答は資料を上書きしない",
  async (action) => {
    const deferred = Promise.withResolvers<{ fileName: string }[]>();
    lookup.mockReturnValueOnce(deferred.promise);
    const { show, control, emit } = start();
    await vi.runAllTimersAsync();
    expect(lookup).toHaveBeenCalledOnce();
    if (action === "manual") control.invalidate();
    else if (action === "dispose") control.dispose();
    else emit(action, "cos(1)");
    await vi.runAllTimersAsync();
    deferred.resolve([{ fileName: GLOBAL_TYPES }]);
    await deferred.promise;
    expect(show).not.toHaveBeenCalledWith("sin");
    if (action === "switch") expect(show).toHaveBeenCalledWith("cos");
    control.dispose();
  }
);
