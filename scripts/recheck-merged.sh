#!/usr/bin/env bash
# PR を新しい main に重ねた形で、verify と同じ決定論的な検査を回し直す (#611 / ADR 0094)。
#
# なぜ要るか: ruleset は strict=false なので、PR の ci-gate は「分岐した時点の main + PR」で
# 通ればマージされる。互いを知らない 2 本の PR がそれぞれ green でも、合わさった main は誰も
# 検査していない (#378 番号の重複、#442 stylelint の一覧)。merge-recheck ワークフローが
# main の push のたびに、開いている PR ごとにこのスクリプトを回す。
#
# 判定:
#   - PR を main に merge できない (衝突) → 対象外 (GitHub がマージを止める)。終了コード 0
#   - 重ねた形で検査がすべて通る → 0
#   - 落ちた検査がある → main だけで同じ検査を回し直す。
#       main だけでも落ちる検査は main 自身の故障で、PR のせいにしない (main の CI が赤くなる)。
#       main だけなら通る検査が 1 つでもあれば、この PR が組み合わせで壊している → 1
#   - 使い方の誤り・git の失敗 → 2
#
# e2e は回さない。揺れで PR を止めないため (#601)。検査の一覧 (CHECKS) は ci.yml の verify に
# ある決定論的な検査と揃える (漂流は scripts/test/merge-recheck.test.ts が見る)。
#
# 使い方 (リポジトリのチェックアウトの上で。作業ツリーは書き換わる):
#   scripts/recheck-merged.sh <main の SHA> <PR の head (SHA か ref)>
# ワークフローでは、merge で PR 側の版に書き換わらないよう一時ディレクトリへ写してから起動する。
set -uo pipefail

if [ $# -ne 2 ]; then
  echo "使い方: scripts/recheck-merged.sh <main の SHA> <PR の head>" >&2
  exit 2
fi
main_sha=$1
pr_head=$2

# verify と同じ並び。`npm run <名前>` で起動する (test は `npm test` と同じ)。
CHECKS=(lint lint:css check:style-suppressions check:css-vars format:check check:numbering check:adr check:doc-refs typecheck test build)

summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$@" >>"$GITHUB_STEP_SUMMARY"
  fi
}

# 依存を入れる。scripts/npm-ci.sh はレジストリの一時障害だけやり直す (#131)。
install() {
  ./scripts/npm-ci.sh
}

# 引数の検査を回し、落ちたものの名前を FAILED に入れる。途中で止めず最後まで回す。
run_checks() {
  FAILED=()
  local c
  for c in "$@"; do
    echo "::group::npm run $c"
    if npm run "$c"; then
      echo "::endgroup::"
    else
      echo "::endgroup::"
      echo "NG: npm run $c"
      FAILED+=("$c")
    fi
  done
}

git checkout -q -f --detach "$main_sha" || exit 2
if ! git -c user.name=merge-recheck -c user.email=merge-recheck@users.noreply.github.com \
  merge -q --no-edit --no-ff "$pr_head"; then
  git merge --abort 2>/dev/null
  echo "::notice::main と衝突するので検査しない (GitHub がマージを止める)"
  summary "衝突: main (\`${main_sha:0:7}\`) に merge できないので検査していない"
  exit 0
fi
merged_lock=$(git rev-parse HEAD:package-lock.json)

if ! install; then
  FAILED=(install)
else
  run_checks "${CHECKS[@]}"
fi
if [ ${#FAILED[@]} -eq 0 ]; then
  echo "OK: main (${main_sha:0:7}) と合わせても検査はすべて通る"
  summary "OK: main (\`${main_sha:0:7}\`) と合わせても検査はすべて通る"
  exit 0
fi
merged_failed=("${FAILED[@]}")

# main だけで回し直し、main 自身の故障を PR のせいにしない。
git checkout -q -f --detach "$main_sha" || exit 2
if [ "$(git rev-parse HEAD:package-lock.json)" != "$merged_lock" ] || [ "${merged_failed[0]}" = install ]; then
  if ! install; then
    echo "::notice::main だけでも依存を入れられない。main 自身の故障として PR のせいにしない"
    summary "main だけでも依存を入れられないので判定しない"
    exit 0
  fi
fi
blamed=()
if [ "${merged_failed[0]}" = install ]; then
  # 重ねた形では依存を入れられず、main だけなら入る (上で確かめた)
  blamed=(install)
else
  run_checks "${merged_failed[@]}"
  main_failed=" ${FAILED[*]} "
  for c in "${merged_failed[@]}"; do
    case "$main_failed" in
      *" $c "*) ;;
      *) blamed+=("$c") ;;
    esac
  done
fi

if [ ${#blamed[@]} -eq 0 ]; then
  echo "::notice::落ちた検査 (${merged_failed[*]}) は main だけでも落ちる。main 自身の故障として PR のせいにしない"
  summary "main だけでも落ちる: ${merged_failed[*]} (PR のせいにしない)"
  exit 0
fi

echo "::error::main (${main_sha:0:7}) と合わせると落ち、main だけなら通る検査: ${blamed[*]}"
# shellcheck disable=SC2016 # バッククォートは Markdown のコード (展開しない)
summary "## 新しい main と合わせると落ちる検査" "" \
  "main (\`${main_sha:0:7}\`) だけなら通るが、この PR と合わせると落ちる:" "" \
  "$(printf -- '- `%s`\n' "${blamed[@]}")" "" \
  "(\`install\` は依存の導入 = scripts/npm-ci.sh、ほかは \`npm run <名前>\`)"
exit 1
