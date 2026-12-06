FROM node:24-alpine

ENV NODE_ENV=production
ENV HOST=0.0.0.0
# Unprivileged by default. Hosts should route to this port (or override PORT).
ENV PORT=4000
# This directory is owned by node and is safe for an initialized named volume.
ENV DATABASE_PATH=/var/lib/no-wave/no-wave.sqlite
# Which runtime serves the API: `node` or `bun`. The image carries both, so a
# deployment switches runtime with an environment variable instead of a
# different image. The health check runs the same runtime, so the container's
# own verdict comes from the runtime that is actually serving.
ENV RUNTIME=node

WORKDIR /app

RUN corepack enable

# Keep the API image reproducible by using the repository's single pnpm lockfile.
# Every workspace manifest is copied because pnpm validates all workspace importers
# against the lockfile, even when only the API package is selected for installation.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web-rr/package.json ./apps/web-rr/package.json
COPY packages/web-http/package.json ./packages/web-http/package.json
COPY packages/web-ui/package.json ./packages/web-ui/package.json
COPY packages/glob-match/package.json ./packages/glob-match/package.json
COPY patches ./patches

RUN pnpm install --frozen-lockfile --prod --filter @no-wave/api

COPY apps/api/src ./apps/api/src
# The readiness probe is a file so that the same file runs under both
# runtimes, in the image and in the repository's own guard.
COPY apps/api/healthcheck.mjs ./apps/api/healthcheck.mjs

# Bun, pinned by the checksum of the official release artifact. The musl
# build is the one that matches this Alpine base; the digest is checked, so
# a changed or truncated download fails the build instead of shipping.
ARG BUN_VERSION=1.4.5
RUN set -eux; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64) asset="bun-linux-x64-musl.zip"; digest="9b6bdba1fa0914b6adfe48e4438212e2c106d9199b77ba642a9b8a3968a49a59" ;; \
      aarch64) asset="bun-linux-aarch64-musl.zip"; digest="d655765d3a0c0fdf707e27c7aa1a4f2c84f1bbc1f759db7e6e3d3c5be414396c" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    apk add --no-cache --virtual .bun-fetch curl unzip; \
    curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${asset}"; \
    echo "${digest}  /tmp/bun.zip" | sha256sum -c -; \
    unzip -j -q /tmp/bun.zip -d /tmp/bun; \
    install -m 0755 /tmp/bun/bun /usr/local/bin/bun; \
    rm -rf /tmp/bun /tmp/bun.zip; \
    apk del --no-network .bun-fetch; \
    /usr/local/bin/bun --version

# SQLite and its WAL/SHM files need a writable parent; application code remains
# owned by root. Docker seeds a newly created named volume from this directory.
RUN mkdir -p /var/lib/no-wave && chown node:node /var/lib/no-wave
USER node

# Probe the actual configured port, independent of curl/wget or external hosts.
# The role selects its own /ready listener; the worker is not an API sidecar.
# The probe runs under the same runtime that serves the API.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD exec "${RUNTIME:-node}" apps/api/healthcheck.mjs

EXPOSE 4000 4001
# The runtime is chosen per deployment: `docker run -e RUNTIME=bun ...` serves
# the same image under Bun. `exec` keeps the runtime in the foreground, so the
# container's signals reach it. An unknown runtime is refused with a sentence
# instead of a "not found" from the shell.
CMD ["sh", "-c", "runtime=\"${RUNTIME:-node}\"; case \"$runtime\" in node|bun) ;; *) echo \"RUNTIME must be node or bun, not $runtime\" >&2; exit 64 ;; esac; exec \"$runtime\" apps/api/src/service.ts"]
