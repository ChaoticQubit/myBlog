# Dev container

The Linux container where every test and every testOS run happens. Nothing is installed on the host.

## What is inside

- Debian bookworm, linux/arm64 or linux/amd64 (picked from `TARGETARCH`)
- Bun 1.4.5, Node LTS (copied from the official `node:lts-bookworm-slim` image), Rust stable through rustup with the `wasm32-unknown-unknown` target
- Playwright with Chromium and WebKit and their system dependencies
- Bend 2.0.41 from the `bendlang/bend` release tarball, sha256 verified, laid out like the official installer (`/opt/bend/bin/bend`, `bend2/`, `guide/`), `BEND_NO_TELEMETRY=1`
- testOS built with `cargo install --locked --git https://github.com/ChaoticQubit/testOS --rev 08db839de3fc124e643ff0794020797a67097d45 testy`

At the pinned revision the testOS package and binary are named `testy`. The image adds a `testos` symlink to it.

## Build

The testOS repository is private. The GitHub token is passed as the BuildKit secret `gh_token`. It is mounted only for the testOS install step, used through a git credential helper that is removed in the same step, and never lands in a layer.

    GH_TOKEN=$(gh auth token) docker compose --profile dev build

Without compose:

    GH_TOKEN=$(gh auth token) docker buildx build --load --secret id=gh_token,env=GH_TOKEN -f docker/dev.Dockerfile -t myblog-dev:local .

## Run

    docker compose --profile dev run --rm dev bash

The repository is mounted at `/work`. Every `node_modules` folder (the root and one per workspace) and `apps/web/.next` are named volumes, so installs and builds inside the container never mix with the host's macOS binaries. A new workspace adds its `node_modules` volume to `docker-compose.yml`.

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
