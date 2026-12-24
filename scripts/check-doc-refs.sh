#!/usr/bin/env bash
# ドキュメントが挙げる参照の実在チェック。リンクの死活は lychee が見るので、
# ここはリンクの形をしていない参照 (共通指示の取り込み・ADR 番号・npm script 名) だけを受け持つ。
#
#   1. エージェント共通の指示の正本 AGENTS.md があり、CLAUDE.md が `@AGENTS.md` の行で取り込んでいるか
#      (取り込みが外れると、Claude Code だけが共通の指示を読まなくなる。#790 / #793)
#   2. 本文中の「ADR NNNN」が docs/decisions/NNNN-*.md として実在するか
#   3. AGENTS.md / CLAUDE.md / README.md / CONTRIBUTING.md / docs/development.md が挙げる
#      npm script が package.json に実在するか
#   4. package.json の npm script がすべて docs/development.md の「コマンド」に載っているか
#      (コマンドの一覧の正本はそこ 1 か所。他の文書は一覧をコピーせず指す)
#
# PR の CI (verify ジョブの `npm run check:doc-refs`) で、その PR が壊した参照を止める。
# 参照先を消す PR と参照する PR の組み合わせは、新しい main に重ねた回し直し
# (scripts/recheck-merged.sh) が拾う。週次の freshness でも回し、取りこぼしを Issue にする。
set -euo pipefail

cd "$(dirname "$0")/.."
fail=0

echo "== 共通指示 (AGENTS.md) の取り込みチェック"
imports_ok=1
if [ ! -f AGENTS.md ]; then
  echo "NG: AGENTS.md が無い。エージェント共通の指示の正本なので、リポジトリ直下に置く" >&2
  imports_ok=0
fi
if [ ! -f CLAUDE.md ]; then
  echo "NG: CLAUDE.md が無い。リポジトリ直下に置き、AGENTS.md を「@AGENTS.md」の 1 行で取り込む" >&2
  imports_ok=0
# Claude Code はコードブロックの中の @ を取り込まないので、フェンスの外の行だけを見る
elif ! awk '
  /^[[:space:]]*(```|~~~)/ { fence = !fence; next }
  !fence && /^@AGENTS\.md[[:space:]]*$/ { found = 1 }
  END { exit found ? 0 : 1 }
' CLAUDE.md; then
  echo "NG: CLAUDE.md が AGENTS.md を取り込んでいない。コードブロックの外に「@AGENTS.md」だけの行を置く" >&2
  imports_ok=0
fi
if [ "$imports_ok" -eq 1 ]; then
  echo "OK: CLAUDE.md が AGENTS.md を取り込んでいる"
else
  fail=1
fi

echo "== ADR 参照の実在チェック"
adr_ok=1
# 追跡されていても作業ツリーに無いファイル (削除直後など) は除く
docs=()
while IFS= read -r f; do
  [ -f "$f" ] && docs+=("$f")
done < <(git ls-files '*.md')
# 参照が 1 件も無いときの grep の「当たり無し」で止まらないよう、パイプの失敗は飲み込む
adr_refs=$(grep -hoE 'ADR [0-9]{4}' "${docs[@]}" | grep -oE '[0-9]{4}' | sort -u || true)
for n in $adr_refs; do
  if ! ls "docs/decisions/${n}-"*.md >/dev/null 2>&1; then
    echo "NG: ADR ${n} を参照しているが docs/decisions/${n}-*.md が無い" >&2
    grep -lE "ADR ${n}" "${docs[@]}" | sed 's/^/    参照元: /' >&2
    adr_ok=0
  fi
done
if [ "$adr_ok" -eq 1 ]; then
  echo "OK: ADR 参照 $(echo "$adr_refs" | wc -w | tr -d ' ') 件すべて実在"
else
  fail=1
fi

echo "== ドキュメントが挙げる npm script の実在チェック"
scripts_json=$(node -e 'process.stdout.write(Object.keys(require("./package.json").scripts).join("\n"))')
named_ok=1
ref_docs=()
for f in AGENTS.md CLAUDE.md README.md CONTRIBUTING.md docs/development.md; do
  if [ -f "$f" ]; then
    ref_docs+=("$f")
  else
    echo "NG: npm script の参照を検査する ${f} が無い (消したか移したなら scripts/check-doc-refs.sh の対象を直す)" >&2
    named_ok=0
  fi
done
named=""
if [ "${#ref_docs[@]}" -gt 0 ]; then
  # 本文・コードブロックを問わず `npm run <name>` を拾う。位置 (ファイル:行) ごと持って NG に添える
  refs=$(grep -HnoE '\bnpm run [a-z0-9:-]+' "${ref_docs[@]}" || true)
  while IFS=: read -r file line ref; do
    [ -n "$ref" ] || continue
    s=${ref#npm run }
    named+="${s}"$'\n'
    # パイプで渡さない。grep -q は見つけると先に終わり、書き手の SIGPIPE を pipefail が失敗にする (#1191)
    if ! grep -qx -- "$s" <<<"$scripts_json"; then
      echo "NG: ${file}:${line} が npm run ${s} を挙げているが package.json の scripts に無い" >&2
      named_ok=0
    fi
  done <<<"$refs"
fi
if [ "$named_ok" -eq 1 ]; then
  echo "OK: npm script 参照 $(printf '%s' "$named" | sort -u | wc -w | tr -d ' ') 件すべて実在 (対象: ${ref_docs[*]})"
else
  fail=1
fi

echo "== npm script が開発ガイドに載っているかのチェック"
listed=$(grep -hoE '\bnpm (run [a-z0-9:-]+|test)\b' docs/development.md | sed -E 's/^npm (run )?//' | sort -u)
missing=0
for s in $scripts_json; do
  if ! grep -qx -- "$s" <<<"$listed"; then
    echo "NG: package.json の npm script「${s}」が docs/development.md に載っていない" >&2
    missing=1
  fi
done
[ "$missing" -eq 0 ] && echo "OK: npm script $(echo "$scripts_json" | wc -w | tr -d ' ') 件すべて開発ガイドに載っている"
[ "$missing" -eq 0 ] || fail=1

exit "$fail"
