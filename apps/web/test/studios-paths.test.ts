/**
 * スタジオの画面の URL (#207 / #282)。サーバとブラウザが同じ組み立てを使う。
 * クラスの頃の URL は、ここで求めた新しい URL へ 301 で転送する (ADR 0043 の決定 1)。
 */

import { describe, expect, it } from "vitest";

import { sanitizeReturnTo } from "../src/lib/session/return-to";
import { generateInviteToken, generateStudioId } from "../src/lib/studios/id";
import {
  STUDIOS_PATH,
  legacyClassRedirect,
  studioJoinPath,
  studioPath,
} from "../src/lib/studios/paths";

const ID = "abcdEFGH1234_-xy";
const TOKEN = "t".repeat(24);

describe("studioPath / studioJoinPath", () => {
  it("スタジオの一覧の下にスタジオページを、その下に招待ページを置く", () => {
    expect(STUDIOS_PATH).toBe("/studios");
    expect(studioPath(ID)).toBe(`/studios/${ID}`);
    expect(studioJoinPath(ID, TOKEN)).toBe(`/studios/${ID}/join/${TOKEN}`);
  });

  it("招待ページはログイン後の戻り先としてそのまま通る", () => {
    // 未ログインで招待 URL を開いた人は、ログインしてからここへ戻る (#210)。
    const path = studioJoinPath(generateStudioId(), generateInviteToken());
    expect(sanitizeReturnTo(path)).toBe(path);
  });
});

describe("legacyClassRedirect", () => {
  it("一覧 /classes は /studios へ", () => {
    expect(legacyClassRedirect("/classes")).toBe("/studios");
    expect(legacyClassRedirect("/classes/")).toBe("/studios");
  });

  it("クラスページ /c/<id> はスタジオページへ", () => {
    expect(legacyClassRedirect(`/c/${ID}`)).toBe(studioPath(ID));
    expect(legacyClassRedirect(`/c/${ID}/`)).toBe(studioPath(ID));
  });

  it("配り済みの招待 URL /c/<id>/join/<token> は新しい招待ページへ (鍵を保つ)", () => {
    expect(legacyClassRedirect(`/c/${ID}/join/${TOKEN}`)).toBe(
      studioJoinPath(ID, TOKEN)
    );
  });

  it("パス片は一度デコードしてから組み立て直す (二重に符号化しない)", () => {
    expect(legacyClassRedirect("/c/a%20b")).toBe("/studios/a%20b");
  });

  it("クラスの URL でないもの・壊れた符号は転送しない", () => {
    expect(legacyClassRedirect("/")).toBeNull();
    expect(legacyClassRedirect("/c")).toBeNull();
    expect(legacyClassRedirect("/c/")).toBeNull();
    expect(legacyClassRedirect(`/c/${ID}/join`)).toBeNull();
    expect(legacyClassRedirect(`/c/${ID}/edit`)).toBeNull();
    expect(legacyClassRedirect(`/c/${ID}/join/${TOKEN}/x`)).toBeNull();
    expect(legacyClassRedirect("/classes/x")).toBeNull();
    expect(legacyClassRedirect("/c/%E0%A4%A")).toBeNull();
  });

  it("転送先は同じサイトの中のパスで、ログイン後の戻り先としても通る", () => {
    for (const legacy of ["/classes", `/c/${ID}`, `/c/${ID}/join/${TOKEN}`]) {
      const target = legacyClassRedirect(legacy);
      expect(target).not.toBeNull();
      expect(sanitizeReturnTo(target ?? "")).toBe(target);
    }
  });
});
