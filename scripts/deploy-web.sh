#!/usr/bin/env bash
# 本体 (apps/web) を本番へ出す。D1 のマイグレーションを当ててから Worker をデプロイする (#666)。
#
# **マイグレーションに失敗したら本体を出さず、その終了コードで落ちる。** スキーマはコードより
# 先に上げる (逆にすると、新しいコードがまだ無い列や表を引く時間帯ができる)。失敗を警告に
# して先へ進むと、その時間帯が「次にマイグレーションが通るまで」続く。権限不足 (7403) でも
# SQL のエラーでも同じ経路を通るので、どちらも止める。適用済みの分は読み飛ばされるので、
# 直したあとは CI を回し直せばそのまま続きから当たる。
#
# preview (別オリジンの実行環境) はこれより前のステップで出す。本体だけ先に上がると
# iframe の参照先が欠けるため。
set -uo pipefail

cd "$(dirname "$0")/../apps/web" || exit 1

# 既定は CI 向け。テストはコマンドを差し替えて、呼ばれた順と終了コードだけを見る。
# Worker の各 version に SHA を残す (#281 / ADR 0049): タグ → SHA → Cloudflare の version と辿れる。
migrate="${DEPLOY_MIGRATE_CMD:-npx wrangler d1 migrations apply p5stage --remote}"
deploy="${DEPLOY_WEB_CMD:-npx wrangler deploy --message ${GITHUB_SHA:?GITHUB_SHA が要ります}}"

echo "::group::D1 のマイグレーションを適用"
# どちらも「コマンドと引数」なので、意図して単語分割させる。
# shellcheck disable=SC2086
$migrate
status=$?
echo "::endgroup::"
if [ "$status" -ne 0 ]; then
  echo "::error::D1 のマイグレーションに失敗したので、本体 (apps/web) はデプロイしません (終了コード ${status})。権限不足 (7403) なら CLOUDFLARE_API_TOKEN に Account / D1 / Edit を付けて CI を回し直してください"
  exit "$status"
fi

echo "::group::web (本体) をデプロイ"
# shellcheck disable=SC2086
$deploy
status=$?
echo "::endgroup::"
exit "$status"
