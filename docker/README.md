# Local preview

`scripts/preview.sh` needs only Docker: it makes `.env` when missing, starts the local database, migrates it, builds and serves the site and starts the admin.
It prints `site: http://127.0.0.1:3000` and the admin `admin: open http://admin.localhost:4100/?key=...` line (the key changes on every start).
The site shows the Sample fixtures; `scripts/preview.sh --real` reads `content/` instead.
The first run builds both apps and takes several minutes.
`scripts/preview.sh --stop` stops the site and the admin and keeps every volume.

# Dev container

The Linux container where every test and every testOS run happens. Nothing is installed on the host.

## What is inside

- Debian bookworm, linux/arm64 or linux/amd64 (picked from `TARGETARCH`)
- Bun 1.4.5, Node LTS (copied from the official `node:lts-bookworm-slim` image), Rust stable through rustup with the `wasm32-unknown-unknown` target
- Playwright with Chromium and WebKit and their system dependencies
- Bend 2.0.41 from the `bendlang/bend` release tarball, sha256 verified, laid out like the official installer (`/opt/bend/bin/bend`, `bend2/`, `guide/`), `BEND_NO_TELEMETRY=1`
- `postgresql-client-17` (psql, pg_dump) from the PGDG apt repository, key fingerprint checked; the major matches the `supabase/postgres` server
- testOS built with `cargo install --locked --git https://github.com/ChaoticQubit/testOS --rev 08db839de3fc124e643ff0794020797a67097d45 testy`

At the pinned revision the testOS package and binary are named `testy`. The image adds a `testos` symlink to it.

## Build

The testOS repository is private. The GitHub token is passed as the BuildKit secret `gh_token`. It is mounted only for the testOS install step, used through a git credential helper that is removed in the same step, and never lands in a layer.

    GH_TOKEN=$(gh auth token) docker compose --profile dev build

Without compose:

    GH_TOKEN=$(gh auth token) docker buildx build --load --secret id=gh_token,env=GH_TOKEN -f docker/dev.Dockerfile -t myblog-dev:local .

## Run

    docker compose --profile dev run --rm dev bash

The repository is mounted at `/work`. Every `node_modules` folder (the root and one per workspace), `apps/web/.next` and `apps/admin/.next` are named volumes, so installs and builds inside the container never mix with the host's macOS binaries. A new workspace adds its `node_modules` volume to `docker-compose.yml`.

## Check

    docker compose --profile dev run --rm dev sh -c 'bun --version && node --version && testos --version && bend --help >/dev/null && echo bend-ok && bunx playwright --version'

Confirm the token is not in the image:

    docker history --no-trunc myblog-dev:local | grep -c x-access-token

The count must be 0.

## Notes

- The Bend installer notes that building native binaries needs clang 19 or newer. This image has no clang, so only running Bend programs is covered.
- The container runs as root. Chromium launched by Playwright may need `--no-sandbox` when run as root.

## Git inside the container

Run the container through `scripts/dev.sh`, for example `scripts/dev.sh bun run test:testos`. The script mounts the repository's shared git folder at its host path, so `git` works inside the container in the main checkout and in every worktree under `.claude/worktrees/`.

## Local Supabase (profile `supabase`)

Two services, bound to 127.0.0.1 only, with named volumes `db_data` and `functions_cache`:

- `db`: `supabase/postgres:17.12.0.010` (pgvector 0.8.2 and pg_trgm 1.6 available), host port 54322, container port 5432.
- `functions`: `supabase/edge-runtime:v1.83.0` serving `supabase/functions/` (`main` routes `/embed` to `embed`), host port 54321, container port 9000. No Supabase CLI. The gte-small model runs in the runtime; the first request downloads its ONNX runtime into `functions_cache` (needs network once).

Both images are pinned by tag and digest in `docker-compose.yml`. The dev container reaches them at `db:5432` and `functions:9000` over the compose network and gets `DATABASE_URL_LOCAL`, `EMBED_URL`, `EMBED_SECRET`, `DB_PASSWORD` from the environment. No `PROD_*` value is passed to it.

Setup: copy `.env.example` to `.env`, fill `DB_PASSWORD` (use `openssl rand -hex 24`, so the URL needs no escaping) and `EMBED_SECRET`. Start from the host, because the dev container has no Docker socket:

    docker compose --profile supabase up -d --wait

Also fill `WEB_READER_PASSWORD`, `INDEXER_PASSWORD` and `OWNER_ADMIN_PASSWORD` (16 to 128 letters, digits, `_` or `-`; `openssl rand -hex 24` works). `0000_init.sql` creates the three login roles without a password; `db:migrate --target local` then sets the passwords from these variables on every run, as client-computed SCRAM-SHA-256 verifiers over stdin, so the plaintext never reaches `pg_stat_statements` or a log. The dev container gets `DATABASE_URL_WEB_READER`, `DATABASE_URL_INDEXER` and `DATABASE_URL_OWNER_ADMIN` for the compose network. For prod, fill `PROD_DATABASE_URL`, `PROD_WEB_READER_PASSWORD`, `PROD_INDEXER_PASSWORD` and `PROD_OWNER_ADMIN_PASSWORD` in `.env` (never the local values) and build the three URLs for Vercel and the admin by hand. `db.ts --target prod` reads these only from the `.env` file at that moment; they are not in the compose environment. `migrate --target prod` sets prod passwords only with `--set-passwords`.

Then, inside the dev container:

    scripts/dev.sh bun run db:migrate --target local
    scripts/dev.sh bun run db:backup --target local
    scripts/dev.sh bun run db:restore --from backups/local-<stamp>.sql [--database NAME] [--replace]

- `migrate` applies `packages/db/migrations/NNNN_name.sql` in order, each in one transaction with its `schema_migrations` row. It refuses a changed or missing applied file and an out-of-order new file. Migration files must not contain their own BEGIN or COMMIT.
- Every `migrate` run re-applies the role attributes, connection limits and per-role settings from `0001_role_limits.sql` and fails if an app role has `BYPASSRLS`. A role can change its own password and settings in Postgres; the re-apply on each run undoes that.
- A non-local host always has its certificate checked: the client hands postgres.js an object with `rejectUnauthorized: true` and the host as `servername`, so `NODE_TLS_REJECT_UNAUTHORIZED=0` cannot switch the check off. The URL says `verify-full` (the default), `verify-ca` (raised to `verify-full`) or `require`; `require` skips the check, so it is refused unless `PGSSLROOTCERT` names a private CA file, which makes it `verify-full` against that file. `disable`, `allow`, `prefer` and unknown modes are refused. The URL port is always used.
- `PGSSLROOTCERT` has one rule for `packages/db/src/client.ts` and `scripts/db.ts`: unset, empty or `system` means the system roots; anything else must be a regular file (a symlink to one is fine; a directory, FIFO or device is refused) and is read once. The pool cache key includes `system` or the file's sha256. For the admin container, put the CA in `secrets/db-ca.crt` (gitignored) and set `DB_CA_FILE=./secrets/db-ca.crt` in `.env`; compose then mounts it as the secret `db_ca` and sets `PGSSLROOTCERT=/run/secrets/db_ca`. With `DB_CA_FILE` empty the secret is `/dev/null` and `PGSSLROOTCERT` stays unset.
- A database URL must not carry `sslrootcert`, `sslcert`, `sslkey`, `port`, `host`, `user` or `password` as query parameters; the error names the parameter, never its value. The environment and the URL authority are the only sources. A URL that holds an unencoded `@`, `#` or `/` in the password is refused as "not a valid URL; percent-encode the password".
- Role hardening on every `migrate` skips `NOCREATEDB`, `NOREPLICATION` and `NOBYPASSRLS` for a role that already lacks the attribute, because a non-superuser admin can change those three only if it holds them itself (PostgreSQL ALTER ROLE).
- `migrate --target prod` needs `PROD_DATABASE_URL` in `.env`, always runs `backup --target prod` first and stops if the backup fails. A prod or local URL pointing at the wrong kind of host is refused.
- `backup` writes `backups/<target>-<UTC stamp>.sql` (gitignored, mode 600) with `pg_dump --schema=public --no-owner`.
- `restore` is local only. It loads into a scratch database and renames it over the target only after the dump loads, so a failing dump leaves the target untouched. The target defaults to `restore_<stamp>`; the scratch database gets the `extensions` schema with `vector` and `pg_trgm`. An existing database with tables is refused without `--replace`. Default privileges owned by other roles are skipped because `postgres` cannot set them.

Test: `scripts/dev.sh bun run test:db` runs the migrate, backup, restore round trip, the embed function checks and the row level security suite (`packages/db/src/rls.test.ts`, in a scratch database) against the running stack. `bun test` runs the security suite too and skips it with a message when the database is not configured or not reachable.

Embed call:

    curl -X POST http://127.0.0.1:54321/embed -H "x-embed-secret: $EMBED_SECRET" -H 'content-type: application/json' -d '{"input":["hello"]}'

## Admin

    bun run admin:dev

Starts the `admin` profile: a production build (`next build && next start`, no dev server endpoints) of the local owner dashboard. The port is published on `127.0.0.1:4100` only. The app inside the container binds `0.0.0.0` so the published port reaches it, and its proxy rejects any `Host` other than `127.0.0.1:4100` or `localhost:4100`, and any request with two `Host` headers.

The admin answers only at `admin.localhost:4100`. A request with Host `127.0.0.1` or `localhost` gets 403, so the key cookie stays host-only on that one name and is never sent to a page on another loopback name or port. Browsers resolve `*.localhost` to loopback without any hosts entry.

Open the dashboard with the URL the server prints on every start, one line in the log:

    admin: open http://admin.localhost:4100/?key=<64 hex characters>

The key is made at start, kept in memory and changes on every restart. The first GET with the right key sets the `admin_key` session cookie (`HttpOnly`, `SameSite=Strict`, no expiry, so it ends with the browser session) and redirects to the same path without the key. Every other request without that cookie gets 403, so another container or process that forges `Host` and `Origin` cannot read a page or flip the target. After a restart, open the new URL.

The admin sits on its own compose network, shared only with `db`; the `dev` container is not on it. It receives only `DATABASE_URL_OWNER_ADMIN` and `PROD_OWNER_ADMIN_URL`. `scripts/admin-isolation.sh`, run on the host, checks the network, the environment and the key.

The repository-root file `.admin-target` (`local` or `prod`, gitignored) picks the database; `prod` needs `PROD_OWNER_ADMIN_URL` in `.env`, a non-local host, and shows a PRODUCTION banner. A `local` target needs a local host (`127.0.0.1`, `localhost`, `db`). Every write form carries the target its page displayed and gets 409 when the target has changed since. An unreadable target shows an error and a reset form, and every write stays refused until it is reset.
