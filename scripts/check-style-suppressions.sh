#!/usr/bin/env bash
# ADR 0064 の移行待ちの一覧 (stylelint-suppressions.json) が減る一方であることを確かめる (#435)。
#
# stylelint の suppressions は、一覧より違反が増えたときは落ちるが、直して減ったときに一覧を
# 縮めなくても落ちない。それでは直した所にまた直書きが戻っても気付けないので、ここで
# 「いまの違反から作り直した一覧」と「コミットされた一覧」が一致することを求める。
# 作り直しは一時ファイルへ書くので、リポジトリの一覧は書き換えない。
set -euo pipefail

cd "$(dirname "$0")/.."

committed=stylelint-suppressions.json
fresh="$(mktemp -d)/stylelint-suppressions.json"
cp "$committed" "$fresh"

# --suppress は、いまの違反を数え直し、無くなった分を一覧から外す (新しい違反も一覧に足す)
npx stylelint "apps/web/src/**/*.{css,astro}" --suppress --suppress-location="$fresh" \
  2> >(grep -v -e ExperimentalWarning -e 'stylelint.io/user-guide/suppressions' -e 'trace-warnings' >&2)

if diff -u "$committed" "$fresh"; then
  echo "OK: 移行待ちの一覧 ($committed) はいまの違反と一致"
else
  echo "NG: 移行待ちの一覧 ($committed) がいまの違反と合わない (上の差分)" >&2
  echo "    - 減った (-) のは直した分。npm run lint:css -- --suppress で一覧から外してコミットする" >&2
  echo "    - 増えた (+) のは新しい違反。一覧に足さず、tokens.css の変数で書き直す" >&2
  echo "      (意図した例外なら /* stylelint-disable-next-line <ルール> -- 理由 */)" >&2
  exit 1
fi
