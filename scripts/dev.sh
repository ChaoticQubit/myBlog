#!/bin/sh
set -eu
MYBLOG_GIT_COMMON=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
export MYBLOG_GIT_COMMON
exec docker compose --profile dev run --rm dev "$@"
