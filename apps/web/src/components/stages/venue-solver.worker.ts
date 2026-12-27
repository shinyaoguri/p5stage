/** 位置を求める計算を、画面の外で動かす (#1491)。続けて頼まれたら、最後の 1 つだけを解く。 */
import { doubtful } from "../../lib/stages/venue-check";
import { fitVenue } from "../../lib/stages/venue-fit";
import type { SolverReply, SolverRequest } from "./venue-solver";

const breath = () => new Promise((done) => setTimeout(done));
const send = (reply: SolverReply) => self.postMessage(reply);
let latest = 0;

self.onmessage = async ({ data }: MessageEvent<SolverRequest>) => {
  const { id, pieces, lamps, marks } = data;
  latest = id;
  // 溜まっている頼みを先に受け取り、古いものは解かない。
  await breath();
  if (id !== latest) return;
  const fitted = fitVenue(pieces, lamps, marks);
  send({ id, fitted });
  if (!fitted.ok && fitted.reason !== "mismatch") return;
  const go = async () => {
    await breath();
    return id === latest;
  };
  const doubts = await doubtful(pieces, lamps, marks, go, fitted);
  if (id === latest) send({ id, doubts });
};
