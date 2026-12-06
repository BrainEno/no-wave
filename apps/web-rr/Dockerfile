# The React Router Web application as a portable container image.
#
# Two stages: the first builds the application, the second runs it. The runtime
# stage installs production dependencies only, so this file is also a test of the
# dependency graph — anything `server.ts` imports at runtime has to be a real
# dependency rather than a devDependency that merely happens to be installed.
#
# There is nothing platform-specific here: `node server.ts` is the same command
# ADR 0012 asks for, the base image is upstream Node, and every input is an
# environment variable. Any host that can run a container can run this.
#
# The runtime is now a *choice* rather than a property of the image: the
# image carries Node.js and Bun, and `RUNTIME` says which one serves.
#
# The base image is `node:24-slim` (glibc) rather than `-alpine` (musl) on
# purpose: the lockfile records esbuild's glibc build, and pnpm selects optional
# platform packages by the running libc, so a musl image installs esbuild without
# a binary and `react-router build` dies a second into the build.

# ---- Build -------------------------------------------------------------------
FROM node:24-slim AS build

WORKDIR /app
RUN corepack enable

# Every workspace manifest has to be copied: pnpm validates all importers
# against the single lockfile even when only one package is installed.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json ./apps/api/package.json
COPY packages/web-ui/package.json ./packages/web-ui/package.json
COPY apps/web-rr/package.json ./apps/web-rr/package.json
COPY packages/web-http/package.json ./packages/web-http/package.json
COPY packages/glob-match/package.json ./packages/glob-match/package.json
COPY patches ./patches

# The build needs devDependencies (vite, @react-router/dev), so NODE_ENV is set
# only after this step: pnpm reads NODE_ENV=production as `--prod`.
#
# `@no-wave/web-ui` is installed with the application because the build compiles
# the shared UI from its source through the `@/*` alias (see
# apps/web-rr/vite.config.ts): those components resolve their own imports —
# Lexical, gsap, react-router — against that package's dependencies, so the
# workspace dependency has to be installed even though the runtime stage needs
# none of it. The build inlines what it used.
RUN pnpm install --frozen-lockfile

COPY packages/web-http ./packages/web-http
COPY packages/web-ui ./packages/web-ui
COPY packages/glob-match ./packages/glob-match
COPY apps/web-rr ./apps/web-rr
COPY scripts/fonts ./scripts/fonts
COPY scripts/lib/font-assets.ts ./scripts/lib/font-assets.ts

ENV NODE_ENV=production
# Generate first-party font WOFF2 subsets at build time instead of shipping
# committed binaries. fontkit/subset-font are build-only root devDependencies;
# the separate runtime stage below does not copy the generator or raw sources.
# test/font-build.test.ts checks emitted assets and client JS, not image contents.
RUN pnpm fonts:prepare
RUN pnpm --filter @no-wave/web-rr build

# ---- Runtime -----------------------------------------------------------------
FROM node:24-slim AS runtime

# Documented inputs only. PORT and HOST are the server's own knobs with defaults
# (3100, 0.0.0.0); API_BASE_URL is how this tier finds the API. No Vercel or
# platform variable is read, and none is needed.
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3100
# Which runtime serves the Web tier: `node` or `bun`. The image carries
# both, so a deployment switches runtime with an environment variable
# instead of a different image. The health check runs the same runtime, so
# the container's own verdict comes from the runtime that is actually
# serving.
ENV RUNTIME=node

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json ./apps/api/package.json
COPY packages/web-ui/package.json ./packages/web-ui/package.json
COPY apps/web-rr/package.json ./apps/web-rr/package.json
COPY packages/web-http/package.json ./packages/web-http/package.json
COPY packages/glob-match/package.json ./packages/glob-match/package.json
COPY patches ./patches

RUN pnpm install --frozen-lockfile --prod --filter @no-wave/web-rr...

# `@no-wave/web-http` is consumed as TypeScript source — Node 24 strips the
# types — so the package body has to travel with the image.
COPY packages/web-http/src ./packages/web-http/src
# Workspace selection includes the build adapter's dependency importer too.
COPY packages/glob-match/src ./packages/glob-match/src
COPY apps/web-rr/server.ts apps/web-rr/compression.ts apps/web-rr/document-security.ts ./apps/web-rr/
COPY apps/web-rr/refresh ./apps/web-rr/refresh
COPY apps/web-rr/upstream ./apps/web-rr/upstream
COPY apps/web-rr/operations ./apps/web-rr/operations
COPY --from=build /app/apps/web-rr/build ./apps/web-rr/build
# The readiness probe is a file so that the same file runs under both
# runtimes, in the image and in the repository's own guard.
COPY apps/web-rr/healthcheck.mjs ./apps/web-rr/healthcheck.mjs

# Bun, pinned by the checksum of the official release artifact. The glibc
# build is the one that matches this base; the digest is checked, so a
# changed or truncated download fails the build instead of shipping.
ARG BUN_VERSION=1.4.5
RUN set -eux; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64) asset="bun-linux-x64.zip"; digest="94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb" ;; \
      aarch64) asset="bun-linux-aarch64.zip"; digest="18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    apt-get update; \
    # ca-certificates is not a dependency of curl on Debian, and the slim
    # base image ships without a CA bundle at all: without it curl fails
    # with "error setting certificate file" before it reaches the network.
    apt-get install -y --no-install-recommends ca-certificates curl unzip; \
    curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${asset}"; \
    echo "${digest}  /tmp/bun.zip" | sha256sum -c -; \
    unzip -j -q /tmp/bun.zip -d /tmp/bun; \
    install -m 0755 /tmp/bun/bun /usr/local/bin/bun; \
    rm -rf /tmp/bun /tmp/bun.zip; \
    apt-get purge -y curl unzip; \
    apt-get autoremove -y; \
    rm -rf /var/lib/apt/lists/*; \
    /usr/local/bin/bun --version

# `server.ts` resolves `RR_BUILD_DIR` / `RR_SERVER_BUILD_DIR` relative to the
# working directory — that is how `pnpm --filter @no-wave/web-rr start` runs it
# — so the container starts from the application directory too.
WORKDIR /app/apps/web-rr

# The server writes nothing to disk, so it does not need to run as root.
USER node

# Local process liveness only: no API dependency, redirects or external tools.
# The probe runs under the same runtime that serves, so the container's
# verdict comes from the runtime that is actually serving.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD exec "${RUNTIME:-node}" healthcheck.mjs

EXPOSE 3100

# The only entry a deployment needs to know. `PORT` and `HOST` come from the
# environment; the client build comes from the build stage. The runtime is
# chosen per deployment: `docker run -e RUNTIME=bun ...` serves the same
# image under Bun. `exec` keeps the runtime in the foreground, so the
# container's signals reach it. An unknown runtime is refused with a
# sentence instead of a "not found" from the shell.
CMD ["sh", "-c", "runtime=\"${RUNTIME:-node}\"; case \"$runtime\" in node|bun) ;; *) echo \"RUNTIME must be node or bun, not $runtime\" >&2; exit 64 ;; esac; exec \"$runtime\" server.ts"]
