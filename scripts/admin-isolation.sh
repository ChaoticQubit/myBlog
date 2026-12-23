#!/bin/sh
# Run from the host. Starts the admin service and proves that it sits alone on its own
# network, shared only with db, and that a sibling on the default network cannot reach it.
set -eu
MYBLOG_GIT_COMMON=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
export MYBLOG_GIT_COMMON
IMAGE=${MYBLOG_DEV_IMAGE:-myblog-dev:local}
compose() { docker compose --profile admin --profile supabase "$@"; }
trap 'compose down' EXIT

PROBE='
    const net = await import("node:net");
    const [host, port] = process.argv.slice(1);
    const socket = net.connect({ host, port: Number(port), timeout: 3000 });
    socket.on("connect", () => { console.log("connected"); process.exit(0); });
    socket.on("timeout", () => { console.log("timeout"); process.exit(1); });
    socket.on("error", (e) => { console.log(e.code ?? "error"); process.exit(1); });
  '

probe() {
  docker run --rm --network "$1" "$IMAGE" bun -e "$PROBE" "$2" "$3"
}

sibling_probe() {
  docker compose --profile dev run --rm --no-deps -T dev bun -e "$PROBE" "$1" "$2"
}

db_networks=$(compose config --format json | python3 -c 'import json,sys; print(" ".join(sorted(json.load(sys.stdin)["services"]["db"]["networks"])))')
echo "db networks: $db_networks"
[ "$db_networks" = "admin default" ] || { echo "FAIL: db must be on default and admin" >&2; exit 1; }

compose up -d admin
admin_id=$(compose ps -q admin)

networks=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$admin_id")
echo "admin networks: $networks"
set -- $networks
[ "$#" -eq 1 ] || { echo "FAIL: admin is on more than one network" >&2; exit 1; }
admin_net=$1

i=0
until [ "$(probe "$admin_net" admin 4100 2>/dev/null || true)" = connected ]; do
  i=$((i + 1))
  [ "$i" -lt 90 ] || { echo "FAIL: admin never listened on the admin network" >&2; exit 1; }
  sleep 2
done
echo "control: a container on $admin_net reaches admin:4100"

admin_ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$admin_net\").IPAddress}}" "$admin_id")
by_name=$(sibling_probe admin 4100 2>/dev/null || true)
by_ip=$(sibling_probe "$admin_ip" 4100 2>/dev/null || true)
echo "sibling on the default network: admin:4100 -> $by_name, $admin_ip:4100 -> $by_ip"
case "$by_name" in ENOTFOUND | EAI_AGAIN | ECONNREFUSED | timeout) ;; *) echo "FAIL: sibling reached admin by name" >&2; exit 1 ;; esac
case "$by_ip" in timeout | EHOSTUNREACH | ENETUNREACH | ECONNREFUSED) ;; *) echo "FAIL: sibling reached admin by address" >&2; exit 1 ;; esac

env_names=$(docker exec "$admin_id" sh -c 'env | cut -d= -f1 | grep -E "URL|PASSWORD|SECRET" | sort | tr "\n" " "')
echo "admin secret env names: $env_names"
[ "$env_names" = "DATABASE_URL_OWNER_ADMIN VERCEL_DEPLOY_HOOK_URL " ] || { echo "FAIL: unexpected env" >&2; exit 1; }
lines=$(docker logs "$admin_id" 2>&1 | grep -c '^admin: open ' || true)
[ "$lines" = 1 ] || { echo "FAIL: expected exactly one open line in the log, got $lines" >&2; exit 1; }
key=$(docker logs "$admin_id" 2>&1 | sed -n 's#^admin: open http://admin.localhost:4100/?key=\([0-9a-f]\{64\}\)$#\1#p')
[ -n "$key" ] || { echo "FAIL: no key line in the log" >&2; exit 1; }

host_port=$(compose port admin 4100 | sed 's/.*://')
[ -n "$host_port" ] || { echo "FAIL: this checkout's admin is not published on the host" >&2; exit 1; }

HTTP_PROBE='
    const http = await import("node:http");
    const [port, method, path, cookie] = process.argv.slice(1);
    const headers = { Host: "admin.localhost:4100", Origin: "http://admin.localhost:4100" };
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: "host.docker.internal", port: Number(port), path, method, headers }, (res) => {
      res.resume();
      console.log(res.statusCode);
    });
    req.on("error", (e) => console.log(e.code ?? "error"));
    req.end();
  '
via_host() {
  docker run --rm --add-host host.docker.internal:host-gateway "$IMAGE" bun -e "$HTTP_PROBE" "$host_port" "$@"
}
forged_get=$(via_host GET /)
forged_post=$(via_host POST /target)
wrong_key=$(via_host GET "/?key=$(printf '0%.0s' $(seq 64))")
wrong_cookie=$(via_host POST /target admin_key=wrong)
echo "via host.docker.internal with forged Host and Origin: GET $forged_get, POST $forged_post, wrong key $wrong_key, wrong cookie $wrong_cookie"
for code in "$forged_get" "$forged_post" "$wrong_key" "$wrong_cookie"; do
  [ "$code" = 403 ] || { echo "FAIL: expected 403" >&2; exit 1; }
done
with_key=$(via_host GET "/?key=$key")
echo "via host.docker.internal with the right key: $with_key"
[ "$with_key" = 303 ] || { echo "FAIL: the right key was not exchanged" >&2; exit 1; }
echo "ok"
