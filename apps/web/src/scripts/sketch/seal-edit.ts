/**
 * 編集の回を区切るよう頼む (#679 / ADR 0108)。エディタの出口 (「作品ページへ」) が、移る前に
 * 呼ぶ (`/api/sketches/:id/seal`)。
 *
 * **失敗しても投げない。** 区切りは作者の接続が切れたときにも Durable Object が打つので、
 * ここが届かなくても作品ページへ移ったところで付く (作品ページに出るのが少し遅れるだけ)。
 * 出口を閉じ込めない。
 */
export async function sealEditSession(sketchId: string): Promise<void> {
  try {
    await fetch(`/api/sketches/${encodeURIComponent(sketchId)}/seal`, {
      method: "POST",
      credentials: "same-origin",
    });
  } catch {
    // 上記のとおり、届かなくても区切りは別の道で付く。
  }
}
