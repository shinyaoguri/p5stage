import { expect, it, vi } from "vitest";
import { COMPLETION_INPUT, typeCompletionPrefix } from "../perf-input";

it("補完の計測条件と実際に一度だけ送る入力をそろえる", async () => {
  const type = vi.fn().mockResolvedValue(undefined);
  await typeCompletionPrefix({ type });
  expect(COMPLETION_INPUT).toEqual({
    prefix: "createCan",
    expected: "createCanvas",
    delayMs: 100,
  });
  expect(type).toHaveBeenCalledExactlyOnceWith("createCan", { delay: 100 });
});

it("入力の失敗を打ち直しや候補の未観測に置き換えない", async () => {
  const error = new Error("入力できません");
  const type = vi.fn().mockRejectedValue(error);
  await expect(typeCompletionPrefix({ type })).rejects.toBe(error);
  expect(type).toHaveBeenCalledOnce();
});
