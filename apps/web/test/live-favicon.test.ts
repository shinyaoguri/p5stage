/**
 * ライブ中のエディタのタブのアイコン (#556)。
 *
 * 見るのは、ライブの色のアイコンにするのは繋がっている間だけで、繋いでいる途中・
 * 断られた・ライブにならない作品では通常のアイコンのままであること
 * (操作列の印が目立つのと同じ条件 — broadcast-indicator.test.ts)。
 */

import { describe, expect, it } from "vitest";

import { faviconHref, showsLiveFavicon } from "../src/scripts/ui/live-favicon";
import { broadcastIndicatorView } from "../src/scripts/sketch/broadcast-indicator";

import type { AuthorPresenceState } from "../src/scripts/sketch/author-presence";

const STATES: AuthorPresenceState[] = [
  "off",
  "connecting",
  "connected",
  "refused",
];

describe("showsLiveFavicon", () => {
  it("繋がっている間だけライブの色のアイコンにする", () => {
    expect(STATES.filter(showsLiveFavicon)).toEqual(["connected"]);
  });

  it("操作列の印がライブ中として目立つ条件と揃う", () => {
    for (const state of STATES) {
      expect(showsLiveFavicon(state), state).toBe(
        broadcastIndicatorView(state).active
      );
    }
  });

  it.each([
    ["dark", "/favicon.svg", "/favicon-live.svg"],
    ["light", "/favicon-light.svg", "/favicon-live-light.svg"],
  ] as const)("%s で接続中だけライブ用の画像を選ぶ", (scheme, normal, live) => {
    for (const state of STATES) {
      expect(faviconHref(scheme, state)).toBe(
        state === "connected" ? live : normal
      );
    }
  });
});
