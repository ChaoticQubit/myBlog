#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
MYBLOG_GIT_COMMON=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
export MYBLOG_GIT_COMMON
compose() { docker compose --profile supabase --profile preview --profile admin "$@"; }

content=fixtures
site=fixtures
sample=1
shows="sample data (fixtures); run scripts/preview.sh --real to show your own content"
for arg in "$@"; do
  case "$arg" in
    --stop)
      compose stop web admin
      exit 0
      ;;
    --real)
      content=
      site=live
      sample=
      shows="your content (from the database and content/); run scripts/preview.sh to show sample data again"
      ;;
    *) echo "usage: scripts/preview.sh [--real | --stop]" >&2; exit 2 ;;
  esac
done
export MYBLOG_CONTENT=$content
export MYBLOG_SITE=$site MYBLOG_PREVIEW_FIXTURES=$sample
echo "preview will show: $shows"

fill_env() {
  umask 077
  tmp=$(mktemp .env.XXXXXX)
  while IFS= read -r line; do
    case "$line" in
      DB_PASSWORD= | EMBED_SECRET= | WEB_READER_PASSWORD= | INDEXER_PASSWORD= | OWNER_ADMIN_PASSWORD=)
        printf '%s%s\n' "$line" "$(openssl rand -hex 24)"
        ;;
      *) printf '%s\n' "$line" ;;
    esac
  done <.env.example >"$tmp"
  mv "$tmp" .env
  echo "created .env with new local passwords"
}

[ -f .env ] || fill_env
for name in DB_PASSWORD EMBED_SECRET WEB_READER_PASSWORD INDEXER_PASSWORD OWNER_ADMIN_PASSWORD; do
  grep -q "^$name=." .env || { echo "preview: $name is empty in .env" >&2; exit 1; }
done

compose up -d --wait db functions
scripts/dev.sh sh -c 'bun install --frozen-lockfile && bun run db:migrate --target local'
reindex_failed=0
scripts/dev.sh sh -c 'MYBLOG_CONTENT="$1" bun run reindex --target local' sh "$MYBLOG_CONTENT" || reindex_failed=1
[ "$reindex_failed" -eq 0 ] || echo "preview: the search index was not built; search answers in keyword mode with no results until you rerun bun run reindex --target local" >&2
echo "building the site (several minutes on a cold start)"
compose up -d --force-recreate --wait --wait-timeout 1200 web
compose up -d --force-recreate admin

tries=0
until line=$(compose logs --no-log-prefix admin 2>/dev/null | grep '^admin: open ' | tail -n 1) && [ -n "$line" ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 240 ] || { echo "preview: the admin printed no key URL" >&2; exit 1; }
  sleep 5
done
echo "site: http://127.0.0.1:3000"
echo "showing: $shows"
echo "$line"
