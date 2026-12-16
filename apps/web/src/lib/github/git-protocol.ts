/**
 * Git の Smart HTTP で push するときの書式 (#980 / ADR 0152)。ネットワークには触らない。
 *
 * 使うのは receive-pack の最小限だけ: 先端の一覧 (ref の広告) を読み、更新の命令と pack を
 * 送り、結果 (`report-status`) を読む。side-band は求めない (進み具合の文言は要らない)。
 *
 * - pkt-line: https://git-scm.com/docs/protocol-common
 * - receive-pack: https://git-scm.com/docs/pack-protocol
 * - Smart HTTP: https://git-scm.com/docs/http-protocol
 */

import { concatBytes, isGitSha, type Bytes } from "./git-objects";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 区切り (`0000`)。 */
export const FLUSH_PKT = "0000";

/** 何も無い先端。ref を新しく作るときの「前の値」。 */
export const ZERO_SHA = "0".repeat(40);

/** 1 行を pkt-line にする (先頭 4 桁の 16 進は自身を含む長さ)。 */
export function pktLine(payload: string): Bytes {
  const body = encoder.encode(payload);
  const length = body.length + 4;
  if (length > 65520) throw new Error("pkt-line が長すぎる");
  return concatBytes([
    encoder.encode(length.toString(16).padStart(4, "0")),
    body,
  ]);
}

/** pkt-line の並びを読む。`null` は区切り (flush)。 */
export function readPktLines(bytes: Uint8Array): (string | null)[] {
  const lines: (string | null)[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length)
      throw new Error("pkt-line が途中で切れている");
    const length = Number.parseInt(
      decoder.decode(bytes.subarray(offset, offset + 4)),
      16
    );
    if (!Number.isInteger(length) || (length > 0 && length < 4)) {
      throw new Error("pkt-line の長さが読めない");
    }
    if (length === 0) {
      lines.push(null);
      offset += 4;
      continue;
    }
    if (offset + length > bytes.length)
      throw new Error("pkt-line が途中で切れている");
    lines.push(decoder.decode(bytes.subarray(offset + 4, offset + length)));
    offset += length;
  }
  return lines;
}

function withoutNewline(line: string): string {
  return line.endsWith("\n") ? line.slice(0, -1) : line;
}

/** 先端の一覧と、受け手ができること (capabilities)。 */
export interface RefAdvertisement {
  /** ref の名前 → 先端の SHA。 */
  readonly refs: ReadonlyMap<string, string>;
  readonly capabilities: ReadonlySet<string>;
}

/**
 * `GET info/refs?service=git-receive-pack` の応答を読む。
 *
 * 形は `# service=git-receive-pack` の行・区切り・ref の行 (最初の行だけ NUL の後に
 * capabilities)・区切り。空のリポジトリは ref の代わりに `capabilities^{}` が 1 行来る。
 * 受け手が `ERR` を返したら、その文言で失敗にする。
 */
export function parseReceivePackAdvertisement(
  bytes: Uint8Array
): RefAdvertisement {
  const lines = readPktLines(bytes);
  let index = 0;
  const first = lines[index];
  if (first !== null && first !== undefined && first.startsWith("ERR ")) {
    throw new Error(withoutNewline(first.slice(4)));
  }
  if (
    first === null ||
    first === undefined ||
    withoutNewline(first) !== "# service=git-receive-pack"
  ) {
    throw new Error("receive-pack の広告ではない");
  }
  index++;
  if (lines[index] !== null) throw new Error("receive-pack の広告の形が違う");
  index++;

  const refs = new Map<string, string>();
  let capabilities = new Set<string>();
  for (let isFirst = true; index < lines.length; index++, isFirst = false) {
    const raw = lines[index];
    if (raw === null || raw === undefined) break;
    if (raw.startsWith("ERR ")) throw new Error(withoutNewline(raw.slice(4)));
    let line = withoutNewline(raw);
    if (isFirst) {
      const nul = line.indexOf("\0");
      if (nul >= 0) {
        capabilities = new Set(
          line
            .slice(nul + 1)
            .split(" ")
            .filter((c) => c !== "")
        );
        line = line.slice(0, nul);
      }
    }
    if (line.startsWith("shallow ")) continue;
    const space = line.indexOf(" ");
    const sha = line.slice(0, space);
    const name = line.slice(space + 1);
    if (space < 0 || !isGitSha(sha)) throw new Error("ref の行が読めない");
    if (name === "capabilities^{}") continue;
    refs.set(name, sha);
  }
  return { refs, capabilities };
}

/**
 * 更新の命令と pack をつないだ POST の本文。
 *
 * 1 回に動かす ref は 1 つ。`old` が受け手の今の先端と違えば受け手が断るので、
 * 「この先端からの更新」という条件を GitHub の側で守らせられる (REST の PATCH には無い)。
 */
export function receivePackRequest(
  ref: string,
  oldSha: string,
  newSha: string,
  capabilities: readonly string[],
  pack: Uint8Array
): Bytes {
  const command = `${oldSha} ${newSha} ${ref}\0${capabilities.join(" ")}\n`;
  return concatBytes([pktLine(command), encoder.encode(FLUSH_PKT), pack]);
}

/** `report-status` の結果。 */
export interface ReportStatus {
  /** `unpack ok` なら null、そうでなければ受け手の文言。 */
  readonly unpackError: string | null;
  /** ref の名前 → `ok` なら null、`ng` なら理由。 */
  readonly refs: ReadonlyMap<string, string | null>;
}

/** POST `git-receive-pack` の応答 (`report-status`) を読む。 */
export function parseReportStatus(bytes: Uint8Array): ReportStatus {
  const lines = readPktLines(bytes).filter(
    (line): line is string => line !== null
  );
  const head = lines[0];
  if (head === undefined) throw new Error("report-status が空");
  if (head.startsWith("ERR ")) throw new Error(withoutNewline(head.slice(4)));
  const unpack = withoutNewline(head);
  if (!unpack.startsWith("unpack "))
    throw new Error("report-status の形が違う");
  const unpackResult = unpack.slice("unpack ".length);

  const refs = new Map<string, string | null>();
  for (const raw of lines.slice(1)) {
    const line = withoutNewline(raw);
    if (line.startsWith("ok ")) {
      refs.set(line.slice(3), null);
    } else if (line.startsWith("ng ")) {
      const rest = line.slice(3);
      const space = rest.indexOf(" ");
      if (space < 0) refs.set(rest, "");
      else refs.set(rest.slice(0, space), rest.slice(space + 1));
    }
  }
  return { unpackError: unpackResult === "ok" ? null : unpackResult, refs };
}
