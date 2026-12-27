/** 研究用の操作の記録の形 (#1340 / ADR 0815)。決めた値だけを通す。 */

import { describe, expect, it } from "vitest";

import {
  RESEARCH_LOG_EVENTS,
  RESEARCH_LOG_MAX_BATCH,
  RESEARCH_LOG_MAX_PER_PAGE,
  VISIT_MAX_MS,
  isResearchLogId,
  newResearchLogId,
  parseResearchLogEvents,
} from "../src/research-log";

const event = {
  tab: "00000000000000aa",
  page: "00000000000000bb",
  seq: 0,
  at: 1200,
  kind: "revision",
  values: { back: "2-4" },
};

describe("parseResearchLogEvents", () => {
  it("どの種類も、決めた値をそろえれば通る", () => {
    const events = Object.entries(RESEARCH_LOG_EVENTS).map(
      ([kind, fields], seq) => ({
        ...event,
        seq,
        kind,
        values: Object.fromEntries(
          Object.entries(fields).map(([name, allowed]) => [name, allowed[0]])
        ),
      })
    );
    expect(parseResearchLogEvents(events)).toEqual(events);
  });

  it.each([
    ["知らない種類", { kind: "typed" }],
    ["オブジェクトが元から持つ名前", { kind: "toString" }],
    ["決めていない値", { values: { back: "3" } }],
    ["足りない欄", { values: {} }],
    ["余分な欄", { values: { back: "2-4", sketch: "abc" } }],
    ["余分なキー", { url: "https://p5stage.org/" }],
    ["ID でない文字列", { page: "someone@example.com" }],
    ["100 ミリ秒より細かい時刻", { at: 1234 }],
    ["訪問の上限を超える時刻", { at: VISIT_MAX_MS }],
    ["負の番号", { seq: -1 }],
    ["上限を超える番号", { seq: RESEARCH_LOG_MAX_PER_PAGE }],
  ])("%s を断る", (_name, change) => {
    expect(parseResearchLogEvents([event, { ...event, ...change }])).toBeNull();
  });

  it("空・多すぎる・配列でないものを断る", () => {
    const many = Array.from({ length: RESEARCH_LOG_MAX_BATCH }, () => event);
    expect(parseResearchLogEvents(many)).toHaveLength(RESEARCH_LOG_MAX_BATCH);
    expect(parseResearchLogEvents([...many, event])).toBeNull();
    expect(parseResearchLogEvents([])).toBeNull();
    expect(parseResearchLogEvents(event)).toBeNull();
  });
});

it("作った ID は毎回違い、形の検査を通る", () => {
  const ids = Array.from({ length: 50 }, newResearchLogId);
  expect(new Set(ids).size).toBe(50);
  expect(ids.every(isResearchLogId)).toBe(true);
});
