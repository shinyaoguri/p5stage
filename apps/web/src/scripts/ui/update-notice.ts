/**
 * p5stage の更新の札 (#834 の案 A / #854)。
 *
 * 開いている画面の版と配信中の版を照合し (ADR 0128 — `revision-watch.ts`)、新しい版を
 * 確かめたら操作列の札 (`components/UpdateNotice.astro`) を出す。出すだけで、フォーカスは
 * 動かさず、再読み込みも作品の再実行もライブの中断もしない。押されたときだけ、ページが
 * 渡した手当て (`setBeforeReload` — 保存の待ち・下書き・未保存の変更の確認) を通してから
 * 再読み込みする。取りやめたら札はそのまま残る (後回しにできる)。
 *
 * 全画面の鑑賞中は札を出さず、「全画面を出る」ボタンに印だけを付ける。出し分けは CSS
 * (`styles/update-notice.css`) が `html[data-service-update]` と全画面の状態から決める。
 */

import { watchRevision, type RevisionWatchDeps } from "./revision-watch";

/** 新しい版を確かめた印。`html` に付け、全画面の出るボタンの印を CSS が描く。 */
export const SERVICE_UPDATE_ATTRIBUTE = "data-service-update";

type BeforeReload = () => Promise<boolean>;

let beforeReload: BeforeReload | null = null;

/**
 * 再読み込みの前の手当てを渡す (エディタが未保存の変更を守る)。true を返せば進める。
 * 渡さないページ (作品ページ) では押せばすぐに再読み込みする。
 */
export function setBeforeReload(run: BeforeReload | null): void {
  beforeReload = run;
}

export interface UpdateNoticeOptions {
  /** 画面をビルドした版。既定はビルドに固定した SHA (ADR 0125)。 */
  readonly built?: string | null;
  readonly deps?: RevisionWatchDeps;
  /** 再読み込み (差し替えはテスト用)。 */
  readonly reload?: () => void;
}

/** 札に照合を結ぶ。ビルドの版が分からない (手元の開発など) ときは何もしない。 */
export function mountUpdateNotice(
  tag: HTMLButtonElement,
  options: UpdateNoticeOptions = {}
): void {
  const reload = options.reload ?? (() => window.location.reload());
  let preparing = false;

  tag.addEventListener("click", () => {
    if (preparing) return;
    preparing = true;
    tag.setAttribute("aria-busy", "true");
    void (async () => {
      let go: boolean;
      try {
        go = beforeReload === null ? true : await beforeReload();
      } catch {
        // 手当てが分からないまま読み直さない。札を残して、もう一度押せるようにする。
        go = false;
      }
      if (go) {
        reload();
        return;
      }
      preparing = false;
      tag.removeAttribute("aria-busy");
    })();
  });

  watchRevision(
    options.built === undefined ? import.meta.env.P5STAGE_SHA : options.built,
    () => {
      tag.hidden = false;
      document.documentElement.setAttribute(SERVICE_UPDATE_ATTRIBUTE, "");
    },
    options.deps === undefined ? {} : { deps: options.deps }
  );
}
