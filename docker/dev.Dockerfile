FROM node:lts-bookworm-slim AS node

FROM debian:bookworm-slim

ARG TARGETARCH
ARG BUN_VERSION=1.4.5
ARG BEND_VERSION=2.0.41
ARG BEND_SHA256_ARM64=1e4b6a30b60b5f0186d69230a3d1ffacf7fb01d00e40573880a0c44e6074ee00
ARG BEND_SHA256_X64=dd76436bd4f9fca944ca3a9afe5c4bfeb1d0049ec82186f174da470ffb73e25b
ARG TESTOS_REV=08db839de3fc124e643ff0794020797a67097d45
ARG PLAYWRIGHT_VERSION=1.66.1

ENV DEBIAN_FRONTEND=noninteractive \
    BEND_HOME=/opt/bend \
    BEND_NO_TELEMETRY=1 \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    CARGO_NET_GIT_FETCH_WITH_CLI=true \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PATH=/opt/bend/bin:/usr/local/cargo/bin:/usr/local/bun/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential ca-certificates clang curl git pkg-config libssl-dev unzip xz-utils \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack

RUN set -eu; \
    case "$TARGETARCH" in \
        arm64) bun_asset=bun-linux-aarch64 ;; \
        amd64) bun_asset=bun-linux-x64 ;; \
        *) echo "unsupported arch $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    base="https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}"; \
    curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/bun.zip "$base/$bun_asset.zip"; \
    curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/bun.sums "$base/SHASUMS256.txt"; \
    want=$(grep " $bun_asset.zip\$" /tmp/bun.sums | cut -d' ' -f1); \
    test -n "$want"; \
    echo "$want  /tmp/bun.zip" | sha256sum -c -; \
    mkdir -p /usr/local/bun/bin; \
    unzip -q /tmp/bun.zip -d /tmp/bun; \
    install -m 0755 "/tmp/bun/$bun_asset/bun" /usr/local/bun/bin/bun; \
    ln -s bun /usr/local/bun/bin/bunx; \
    rm -rf /tmp/bun /tmp/bun.zip /tmp/bun.sums

RUN set -eu; \
    case "$TARGETARCH" in \
        arm64) bend_arch=arm64; bend_sha="$BEND_SHA256_ARM64" ;; \
        amd64) bend_arch=x64; bend_sha="$BEND_SHA256_X64" ;; \
        *) echo "unsupported arch $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    name="bend-${BEND_VERSION}-linux-${bend_arch}.tar.gz"; \
    curl --proto '=https' --tlsv1.2 -fsSL -o "/tmp/$name" \
        "https://github.com/bendlang/bend/releases/download/v${BEND_VERSION}/$name"; \
    echo "$bend_sha  /tmp/$name" | sha256sum -c -; \
    mkdir -p "$BEND_HOME/bin" /tmp/bend-x; \
    tar -xzf "/tmp/$name" -C /tmp/bend-x; \
    mv /tmp/bend-x/bend/bend2 /tmp/bend-x/bend/guide "$BEND_HOME/"; \
    mv /tmp/bend-x/bend/bin/bend "$BEND_HOME/bin/bend"; \
    rm -rf /tmp/bend-x "/tmp/$name"

RUN set -eu; \
    case "$TARGETARCH" in \
        arm64) triple=aarch64-unknown-linux-gnu ;; \
        amd64) triple=x86_64-unknown-linux-gnu ;; \
        *) echo "unsupported arch $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/rustup-init \
        "https://static.rust-lang.org/rustup/dist/$triple/rustup-init"; \
    chmod +x /tmp/rustup-init; \
    /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain stable \
        --target wasm32-unknown-unknown; \
    rm /tmp/rustup-init

RUN --mount=type=secret,id=gh_token,required=true \
    set -eu; \
    git config --global credential.helper \
        '!f() { echo username=git; echo "password=$(cat /run/secrets/gh_token)"; }; f'; \
    cargo install --locked --git https://github.com/ChaoticQubit/testOS --rev "$TESTOS_REV" testy; \
    git config --global --unset-all credential.helper; \
    rm -f /root/.gitconfig; \
    rm -rf "$CARGO_HOME/registry" "$CARGO_HOME/git"; \
    ln -s testy /usr/local/cargo/bin/testos

RUN npm install -g "playwright@${PLAYWRIGHT_VERSION}" \
    && playwright install --with-deps chromium webkit \
    && rm -rf /var/lib/apt/lists/* /root/.npm

ARG PG_MAJOR=17
ARG PGDG_KEY_FPR=B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8

RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends gnupg; \
    curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/pgdg.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc; \
    got=$(gpg --show-keys --with-colons /tmp/pgdg.asc | awk -F: '/^fpr/ {print $10; exit}'); \
    test "$got" = "$PGDG_KEY_FPR"; \
    gpg --dearmor -o /usr/share/keyrings/pgdg.gpg /tmp/pgdg.asc; \
    echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends "postgresql-client-${PG_MAJOR}=${PG_MAJOR}.*"; \
    apt-get purge -y --auto-remove gnupg; \
    rm -rf /var/lib/apt/lists/* /tmp/pgdg.asc

WORKDIR /work
CMD ["bash"]
