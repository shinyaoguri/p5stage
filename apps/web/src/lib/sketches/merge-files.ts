/**
 * 保存が競合したときに、手元の編集と最新の版を混ぜる (#664)。
 *
 * 別のタブや GitHub で先に保存された作品に、古い版の上で書いた一式をそのまま送ると、
 * 相手が足したファイルが「手元で消したもの」に見えて Gist から消える。保存は編集元の版を
 * 添えて断られる (`revision_conflict`) ので、ここで最新の版と突き合わせてから送り直す。
 *
 * 基準は**編集元の版の中身** (`base`)。名前ごとに、base から変えたのが手元か相手か
 * (あるいは両方か) を見る。両方が違うように変えた名前は手元を採り、`conflicts` で返す —
 * 保存すると相手の変更を上書きすることを、呼び出し側が利用者に言うため。
 *
 * **どちらの作業も黙って消さない**側に倒す。片方で消し、もう片方で変えた名前は、
 * 変えた方の中身で残して競合にする。要らなければ見てから消し直せばよい。
 *
 * Gist が外で編集されたときの自動の統合 (`gist-rebase.ts` — #1183) も同じ判定を使う。あちらは
 * 見せる相手がいないので、`conflicts` が 1 つでもあれば結果を使わずに同期を止める。
 */

import type { SketchFiles } from "@p5stage/shared";

export interface MergeInput {
  /** 編集元の版の中身。分からなければ null (相手にしか無い名前を足すだけにする)。 */
  readonly base: SketchFiles | null;
  /** 手元 (エディタ) の今の中身。 */
  readonly local: SketchFiles;
  /** 最新の版の中身。 */
  readonly remote: SketchFiles;
}

export interface MergeResult {
  readonly files: SketchFiles;
  /** 両方が違うように変えた名前。並びは結果の並びのまま。 */
  readonly conflicts: readonly string[];
}

/** 名前の中身。無ければ undefined (`constructor` のような名前を取り違えない)。 */
function read(files: SketchFiles, name: string): string | undefined {
  return Object.hasOwn(files, name) ? files[name] : undefined;
}

/**
 * 名前ごとの結果。undefined は「この名前は無い (消えた)」。
 *
 * base が null のときは、どの名前も「手元と相手が base から別々に書いた」と見なせないので、
 * 手元にあれば手元、無ければ相手を採る (消す側に倒さない)。
 */
function mergeOne(
  base: string | undefined,
  local: string | undefined,
  remote: string | undefined,
  knownBase: boolean
): { readonly value: string | undefined; readonly conflict: boolean } {
  if (local === remote) return { value: local, conflict: false };
  if (!knownBase) {
    return {
      value: local ?? remote,
      conflict: local !== undefined && remote !== undefined,
    };
  }
  if (local === base) return { value: remote, conflict: false };
  if (remote === base) return { value: local, conflict: false };
  // 両方が base から違うように変えた。消えた側ではなく、書いた側を採る。手元も書いて
  // いれば手元を採る (利用者が今見ている中身)。
  return { value: local ?? remote, conflict: true };
}

export function mergeSketchFiles(input: MergeInput): MergeResult {
  const base = input.base ?? {};
  const knownBase = input.base !== null;
  const { local, remote } = input;

  // 並びは手元の順を保ち、相手から来た名前は後ろへ。タブの並びが勝手に入れ替わらない。
  const names = [...Object.keys(local)];
  for (const name of [...Object.keys(remote), ...Object.keys(base)]) {
    if (!names.includes(name)) names.push(name);
  }

  const files: Record<string, string> = {};
  const conflicts: string[] = [];
  for (const name of names) {
    const merged = mergeOne(
      read(base, name),
      read(local, name),
      read(remote, name),
      knownBase
    );
    if (merged.value === undefined) continue;
    files[name] = merged.value;
    if (merged.conflict) conflicts.push(name);
  }
  return { files, conflicts };
}
