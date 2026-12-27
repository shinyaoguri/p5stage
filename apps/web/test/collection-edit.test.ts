/** コレクションの編集で、送る前に確かめる変更 (#1486 / ADR 1461 決定 1)。 */

import { describe, expect, it } from "vitest";

import { memberFacingConfirm } from "../src/scripts/studios/collection-edit";

describe("memberFacingConfirm", () => {
  const OPEN = { draft: false, hostsOnly: true };
  const DRAFT = { draft: true, hostsOnly: true };

  it("メンバーに見せる向きの変更は確かめる", () => {
    expect(memberFacingConfirm(DRAFT, "draft", false)?.title).toBe(
      "このコレクションをメンバーに見せますか"
    );
    expect(memberFacingConfirm(OPEN, "hostsOnly", false)?.title).toBe(
      "出された作品をメンバー全員に見せますか"
    );
  });

  it("隠す向き・準備中の間・ほかの欄は、そのまま送る", () => {
    expect(memberFacingConfirm(OPEN, "draft", true)).toBeNull();
    expect(memberFacingConfirm(OPEN, "hostsOnly", true)).toBeNull();
    expect(memberFacingConfirm(DRAFT, "hostsOnly", false)).toBeNull();
    expect(memberFacingConfirm(OPEN, "publicOnly", false)).toBeNull();
  });
});
