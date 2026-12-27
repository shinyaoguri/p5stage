/**
 * E2E のブラウザの起動のしかた。
 *
 * spec が `test.use({ launchOptions })` を書くと、Playwright は設定の値と足し合わせず**丸ごと
 * 置き換える**。引数を足したい spec (偽のカメラなど) が下の振り向けを落とし、本物の CDN に頼って
 * いた (#1475) ので、起動のオプションはここの `offlineLaunch` で作る。
 */

import { FAKE_CDN_PORT } from "./origins";
import { P5_CDN_URL } from "./p5";

/**
 * 版の合わないブラウザしか無い環境 (Claude Code のクラウド環境など。#1004) のために、
 * `PW_CHROMIUM_EXECUTABLE` で Chromium の実行ファイルを指せるようにする。
 * 未設定 (CI・手元) では何も足さず、`npx playwright install chromium` で入れたものを使う。
 */
export const chromiumExecutable: { executablePath?: string } = process.env
  .PW_CHROMIUM_EXECUTABLE
  ? { executablePath: process.env.PW_CHROMIUM_EXECUTABLE }
  : {};

/**
 * **外部の名前をどれも引けなくして**起動する (#787)。E2E のオリジンは `localhost`・`*.localhost`・
 * `127.0.0.1` だけで、外へ出る理由が無い。CDN に届かない環境と同じ条件を CI でも常に作り、
 * 外部に頼るテストが入ればどこでも同じように落ちるようにする。
 *
 * - 既定のスケッチが読む p5.js の CDN だけは、名前を偽 CDN (`e2e/fake-cdn/server.ts`) へ
 *   振り向け、npm の p5 で答える。偽 CDN の自己署名の証明書を受け入れさせる
 * - 運営用の Web Analytics (#828) は E2E でもトークンを入れて `/` と `/explore` に載るが、
 *   これでビーコンの配信元と送信先にも届かず、どのテストからも Cloudflare へ出ない。中身を
 *   確かめる `web-analytics.spec.ts` は `page.route` でテストの中で差し替える (route は
 *   名前を引く前に答えるので、この規則に関わらず届く)
 *
 * @param args spec が足す起動の引数
 */
export function offlineLaunch(args: readonly string[] = []): {
  executablePath?: string;
  args: string[];
} {
  return {
    ...chromiumExecutable,
    args: [
      `--host-resolver-rules=${[
        `MAP ${new URL(P5_CDN_URL).hostname} 127.0.0.1:${FAKE_CDN_PORT}`,
        "MAP * ~NOTFOUND",
        "EXCLUDE localhost",
        "EXCLUDE *.localhost",
        "EXCLUDE 127.0.0.1",
      ].join(", ")}`,
      "--ignore-certificate-errors",
      // 環境が `https_proxy` を持っていると、ブラウザは外への要求をそのプロキシへ送り、
      // 上の `--host-resolver-rules` の振り向けが効かない (#1004)。E2E のオリジンは
      // ローカルだけなので、プロキシを通さず直に出す。プロキシの無い環境では何も変えない
      "--proxy-server=direct://",
      ...args,
    ],
  };
}
