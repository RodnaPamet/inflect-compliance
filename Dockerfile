# ─── Stage 1: Dependencies ─────────────────────────────────
FROM node:24.23-alpine AS deps
WORKDIR /app

# `npm ci` — strict, deterministic install: installs exactly the
# package-lock.json tree and fails if it is out of sync with
# package.json. Never `npm install` in an image build (it can mutate
# the lockfile and resolve fresh versions, defeating reproducibility).
# `patches/` MUST be copied BEFORE `npm ci`. The `postinstall` hook is
# `patch-package`, which applies every patch in that directory — and exits 0
# with "No patch files found" when the directory is absent. So installing first
# and copying patches later (as this stage used to do) produced an image where
# every patch was silently skipped, while the same patch applied correctly
# locally and in CI. That divergence only ever manifests in production, with no
# failing check anywhere. See tests/guards/dockerfile-patch-ordering.test.ts.
COPY package.json package-lock.json ./
COPY patches ./patches
# The workspace manifest, and the failure it prevents is SILENT rather than
# loud. `package.json` declares `workspaces: ["packages/*"]`, so the lockfile
# carries a `packages/ui` node and a `node_modules/@inflect/ui` link entry. The
# design doc predicted `npm ci` would FAIL here without this file. Measured, it
# does not: it exits 0, installs 2004 packages instead of 2005, and simply omits
# `node_modules/@inflect/ui` — so the image would ship a tree where
# `import … from '@inflect/ui'` does not resolve, with nothing red anywhere. With
# this line the link is created (`node_modules/@inflect/ui -> ../../packages/ui`)
# and the count is 2005. The package is empty today, which is exactly why the
# line has to land now: the first moved file would otherwise fail in the builder,
# and the deps stage is the last place anyone would look.
COPY packages/ui/package.json ./packages/ui/
RUN npm ci

# ─── Stage 2: Builder ──────────────────────────────────────
FROM node:24.23-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Generate Prisma client
RUN npx prisma generate

# Build Next.js (skip env validation — real vars provided at runtime).
# --webpack: build with webpack, NOT Next 16's default Turbopack. The
# strict production CSP (script-src 'nonce-…' 'strict-dynamic', no
# unsafe-eval) needs the bundler runtime to put the nonce on every
# dynamically-loaded chunk. Webpack does (via __webpack_nonce__ →
# script.setAttribute('nonce', …)); Turbopack's runtime sets no nonce and
# relies on strict-dynamic propagation, which left some dynamic chunks
# blocked by script-src-elem. See docs/implementation-notes/2026-06-05-csp-webpack-bundler.md.
ENV SKIP_ENV_VALIDATION=1
ENV NEXT_TELEMETRY_DISABLED=1
# The in-container `next build` OOM'd (JS heap) once the app grew — the PR
# CI Build job already runs with --max-old-space-size=6144, but the
# Dockerfile build had no heap bump, so the GHCR image publish (main-only)
# started failing and prod stopped receiving new images. Match CI headroom
# (runners have 16 GB) for both the Next build and the worker bundle.
# 10240 since 2027-01-01: the build had grown to within a few hundred MB of
# 8192 and failed now and then (see the note on ci.yml's `build` step).
ENV NODE_OPTIONS="--max-old-space-size=10240"
# `.next/trace` is Next.js's BUILD-time telemetry trace, ~83 MB on this
# project. Nothing reads it at runtime — there is no reference to it anywhere
# in src/, scripts/ or deploy/.
#
# It was not merely dead weight. Trivy's secret scanner walks every file in
# the image, and an 83 MB blob pushed the scan past its default 5-minute
# deadline:
#     FATAL run error: image scan error: ... context deadline exceeded
# The job then produced no SARIF at all. A security gate that intermittently
# TIMES OUT is worse than a slow one, because the cheapest response to it is
# to re-run until it passes — which is how a gate stops being a gate.
#
# Deleted HERE, in the builder, rather than in the runner stage. The runner
# does `COPY --from=builder /app/.next`, so removing it afterwards would
# shrink the working tree while leaving the bytes sitting in the COPY layer,
# and the image would still carry them.
#
# `.next/cache/webpack` goes on the same line, for the same reason (#6178).
# It is webpack's persistent BUILD cache: 4.1 GiB of the 4.3 GiB `.next`
# layer, measured out of main's image tarball on 2026-12-08 (server 3.4 GiB,
# client 0.7 GiB, edge 0.1 GiB). `next start` never reads it, which is why
# the CI build artifact already excludes `.next/cache` (ci.yml, "Upload build
# output"). Only `webpack/` is removed: the rest of `.next/cache` is a few
# kilobytes, and Next writes its run-time caches (images, fetch) there
# itself. The production VM keeps every old copy of this image until it is
# pruned, so 4 GiB here was 4 GiB of disk per leftover (#6178).
#
# Since 2026-12-14 next.config.js turns that cache off for every production
# build, so `next build` no longer writes `.next/cache/webpack` at all; writing
# it was the build's memory peak. The `rm` stays as a backstop: if the cache
# is ever turned back on, it still never reaches the image.
RUN npx next build --webpack && rm -rf .next/trace .next/cache/webpack

# Build the standalone BullMQ worker + scheduler bundles. esbuild is
# a devDependency, so this MUST run before the prune below. Produces
# self-contained dist/worker.mjs + dist/scheduler.mjs (node_modules
# external) — the `worker` compose service runs these.
RUN npm run build:worker

# Prune dev dependencies before the runner stage copies node_modules.
# Without this, the runtime image carries ts-jest, semantic-release,
# playwright, and friends — including their transitive CVEs (e.g.
# handlebars@4.7.8 via ts-jest) — which Trivy then reports as
# production vulnerabilities even though the runtime never executes
# those modules.
RUN npm prune --omit=dev

# Drop the workspace symlinks. `npm ci` creates one per folder in `packages/`
# (`node_modules/@inflect/ui -> ../../packages/ui` and its siblings) and the prune
# above KEEPS them, but the runner stage copies `.next`, `node_modules`,
# `package.json`, `prisma`, `public`, `dist` and two scripts — never `packages/`.
# So the runtime image shipped symlinks pointing at paths it does not contain
# (#3204, first read out of the actual image by #3193).
#
# Removing them rather than copying `packages/` is the §3 reading of the design:
# `@inflect/ui` ships SOURCE with no build step and the CONSUMER compiles it, so
# it is a build-time specifier. `next build` and `build:worker` both ran above, so
# nothing after this point needs to resolve it — and if something ever does, this
# turns a silent dangling link into a loud failure, which is the direction worth
# failing in. The other two are a development stub and the stand-in for a release
# plugin; nothing at runtime names either.
#
# Named one by one, not `rm -rf node_modules/@inflect`: a future @inflect package
# that IS needed at runtime must not be swept away by this line. `rmdir` only
# succeeds while a scope directory is empty. A new folder in `packages/` has to be
# named here: tests/guards/runner-ships-no-dangling-workspace-link.test.ts.
RUN rm -f node_modules/@inflect/ui node_modules/@inflect/sap-mcp-stub node_modules/@semantic-release/npm \
 && { rmdir node_modules/@inflect node_modules/@semantic-release 2>/dev/null || true; }

# ─── Stage 3: Runner ──────────────────────────────────────
FROM node:24.23-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# System deps for Prisma, carrying an explicit SECURITY FLOOR.
#
# `apk add --no-cache openssl` was not enough, and the reason is Docker, not
# apk. `--no-cache` is an APK flag — "do not keep the package index" — and has
# nothing to do with Docker's layer cache. CI builds with `cache-from:
# type=gha`, so once this layer exists it is restored verbatim and keeps
# shipping whatever Alpine happened to have the day it was built.
#
# That is how CVE-2026-14456 (openssl QUIC DoS, HIGH) came to sit in the
# published image while `apk add openssl` against a current index would have
# fixed it on its own: verified against node:24-alpine, a fresh
# `apk add --no-cache openssl` upgrades libcrypto3/libssl3 3.5.7-r0 -> 3.5.8-r0
# unprompted. The package manager was right; the layer was old.
#
# The floor does two things a bare `add` cannot:
#   • RAISING IT BUSTS THIS LAYER. That is the documented remediation for the
#     next advisory — bump the floor, and every layer from here rebuilds. A
#     one-off edit would clear today's finding and then go stale again, which
#     is the failure being fixed, not a fix for it.
#   • IT FAILS THE BUILD. `apk add "openssl>=X"` exits 1 when Alpine cannot
#     satisfy the constraint (verified), so a version pulled from the repo is
#     loud at build time instead of quietly resolving to something older.
#
# 2026-12-02: raised to OpenSSL 3.5.10-r0 (CVE-2026-107494, QUIC DoS) and given
# a busybox floor, 1.37.0-r32 with its ssl_client (CVE-2026-140044): both HIGH,
# against the unchanged base image, and red on main's Trivy scan.
#
# 2026-12-18: busybox floor raised to 1.38.0-r12 (CVE-2026-124747, HIGH: heap
# overflow in wget's FTP resume) for busybox, ssl_client and busybox-binsh. The
# base had moved to Alpine 3.25 with 1.38.0-r9, so the old 1.37 floor no longer
# moved anything. busybox-binsh is named because it is a subpackage of the same
# source with no versioned dependency on busybox: upgrading busybox alone can
# leave it behind, and Trivy reports it separately. This blocked the GHCR
# publish gate (no image pushed) from 06:56 UTC that day.
RUN apk add --no-cache "openssl>=3.5.10-r0" \
    "busybox>=1.38.0-r12" "busybox-binsh>=1.38.0-r12" "ssl_client>=1.38.0-r12"

# REMOVE the npm CLI from the runtime image.
#
# This used to `npm install -g npm@<pin>` to get newer copies of the
# packages npm vendors, because Trivy scans them as part of the image and
# no application dependency bump can reach them. That was a treadmill, and
# on 2026-09-30 it stopped moving: `.trivyignore` exempts BY CVE ID, so
# CVE-2026-102276 and CVE-2026-102278 — new ids against the same
# brace-expansion 5.0.7 that was already an accepted risk — re-broke the
# publish gate with no push required. The image had not changed; the
# advisory list had. Three HIGHs, every one of them under
# /usr/local/lib/node_modules/npm/.
#
# The comment that stood here said npm was NOT removable, because
# `scripts/entrypoint.sh` ran `npx --yes prisma@<pin> migrate deploy` on
# every container start. That stopped being true on 2026-08-22, when the
# entrypoint moved to the local binary — and
# `tests/guards/runner-never-invokes-npm.test.ts` was written to lock that
# change in. So the constraint was already gone; only the comment kept it
# alive, and with it the reason nobody revisited this.
#
# Nothing in the runtime needs the CLI. The app is
# `exec node_modules/.bin/next start`, migrations are
# `./node_modules/.bin/prisma migrate deploy`, the seeds are
# `node dist/*.mjs`, and the worker is `node dist/{scheduler,worker}.mjs`.
# `npm` is in neither `dependencies` nor `devDependencies`, and
# `npm prune --omit=dev` above strips the transitive copy, so removing the
# global tree leaves no npm in the image at all.
#
# This is the structural version of the exemptions' own argument. They each
# say the vendored copy is "unreachable because the server never invokes
# the npm CLI" — which is a reason not to SHIP it, not a reason to keep
# exempting it. A package that is absent needs no CVE triage.
#
# `corepack` goes too: it is a package-manager shim with no runtime caller
# here, and leaving it would keep a second vendored tree in the scan.
RUN rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm \
           /usr/local/bin/npx \
           /usr/local/bin/corepack \
           /root/.npm \
    && ! command -v npm \
    && ! command -v npx

# Non-root user
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

# Copy build output
COPY --chown=nextjs:nodejs --from=builder /app/public ./public
COPY --chown=nextjs:nodejs --from=builder /app/.next ./.next
COPY --chown=nextjs:nodejs --from=builder /app/node_modules ./node_modules
COPY --chown=nextjs:nodejs --from=builder /app/package.json ./package.json
COPY --chown=nextjs:nodejs --from=builder /app/prisma ./prisma
# The YAML framework libraries and mapping sets, read from disk by
# dist/sync-framework-libraries.mjs at container start (the entrypoint's
# step 1f). Without them the sync finds no libraries and imports nothing.
COPY --chown=nextjs:nodejs --from=builder /app/src/data/libraries ./src/data/libraries
# The Bulgarian catalogue-content dictionaries (#5996), read from disk by
# `bgDictionaries` in src/data/content-i18n/bg/index.ts at `process.cwd()` on
# the first lookup. They are not imported, because 20 MB of JSON compiled into
# the server bundle took the build past its memory ceiling. Without them every
# catalogue text shows in English.
COPY --chown=nextjs:nodejs --from=builder /app/src/data/content-i18n ./src/data/content-i18n
# The report fonts (#5996), read from disk by `createPdfDocument` in
# src/lib/pdf/pdfKitFactory.ts at `process.cwd()`. Without them no PDF can be
# generated at all; with PDFKit's built-in Helvetica, Cyrillic printed as
# garbage.
COPY --chown=nextjs:nodejs --from=builder /app/src/data/fonts ./src/data/fonts
# The agent skills, read from disk by `loadSkillCorpus` in
# src/lib/agentic/flue/skills/index.ts at `process.cwd()` on every Flue run
# start, in the web tier and the worker alike. Without them every start fails
# with ENOENT and answers 500 (#4301). Each skill's SKILL.md, evaluation set
# and evaluation-record.json travel together; the mount gate reads all three.
# tests/guardrails/catalogue-reaches-production.test.ts holds every such read.
COPY --chown=nextjs:nodejs --from=builder /app/src/lib/agentic/flue/skills ./src/lib/agentic/flue/skills
# And each module's own skills, by the same loader (src/lib/modules/agent-skills.ts).
COPY --chown=nextjs:nodejs --from=builder /app/src/lib/modules/crm/skills ./src/lib/modules/crm/skills
COPY --chown=nextjs:nodejs --from=builder /app/src/lib/modules/erp/skills ./src/lib/modules/erp/skills
COPY --chown=nextjs:nodejs --from=builder /app/src/lib/modules/pm/skills ./src/lib/modules/pm/skills
# And the sets and records of its other texts (src/lib/modules/model-texts.ts):
# a template without its record is left out of the agent builder.
COPY --chown=nextjs:nodejs --from=builder /app/src/lib/modules/crm/texts ./src/lib/modules/crm/texts
COPY --chown=nextjs:nodejs --from=builder /app/src/lib/modules/erp/texts ./src/lib/modules/erp/texts
COPY --chown=nextjs:nodejs --from=builder /app/src/lib/modules/pm/texts ./src/lib/modules/pm/texts
# The vendored OpenShell gRPC contract, read from disk by `grpcSandboxTransport`
# in src/lib/agentic/openshell/grpc-transport.ts at `process.cwd()` the first
# time a sandbox call is made (#4561). Without it the loader throws ENOENT and
# every collection fails SANDBOX_UNREACHABLE — which is the refusing default,
# so the failure would look like an absent gateway rather than an absent file.
# tests/guardrails/catalogue-reaches-production.test.ts derives this directory
# from that read and fails until this line exists.
COPY --chown=nextjs:nodejs --from=builder /app/vendor/openshell-proto ./vendor/openshell-proto
# The vendored A2A v1.0.1 contract, read from disk by `grpc-codec.ts` the first
# time the `a2a-grpc` listener (`node dist/a2a-grpc.mjs`) builds its service
# (#6124). Without it the listener fails to start; the catalogue guardrail
# derives this directory from that read, as for the OpenShell one.
COPY --chown=nextjs:nodejs --from=builder /app/vendor/a2a-proto ./vendor/a2a-proto
# The PII detector's evaluation records, read from disk by `resolvePiiDetector`
# in src/lib/ai/pii/mount.ts at `process.cwd()` whenever AI_PII_BASE_URL is set.
# The record is the mount condition (Presidio Phase 1.4): without this copy the
# gate finds no record and the detector never mounts, which fails closed and so
# would read as an unconfigured detector rather than a missing file.
# tests/guardrails/catalogue-reaches-production.test.ts derives this directory
# from that read and fails until this line exists.
COPY --chown=nextjs:nodejs --from=builder /app/evals/pii/records ./evals/pii/records
# The fixture corpus the PII records are scored against, read by the same gate:
# a record mounts only when it is bound to this exact corpus (its hash), so
# without it the gate refuses NO_CORPUS. `.dockerignore` excludes tests/ and
# re-includes this one directory for that reason. It is seeded, synthetic data.
COPY --chown=nextjs:nodejs --from=builder /app/tests/fixtures/pii ./tests/fixtures/pii
# The `search_knowledge` mount gate's inputs, read from disk by
# `resolveKnowledgeSearchMount` in src/app-layer/services/knowledge-search-mount.ts
# at `process.cwd()` when VECTOR_STORE_BACKEND=pgvector and an embedding route
# is configured (vector store Phase 3.5): the RAG evaluation records, the
# authored set they answer, and the cost meter's price table and shares the
# record check is given. Without them the gate finds no record and the tool is
# never offered, which fails closed and so would read as "not evaluated" rather
# than as a missing file. Data only: no Python and no harness code is copied.
# tests/guardrails/catalogue-reaches-production.test.ts derives each directory
# from that read and fails until its line exists.
COPY --chown=nextjs:nodejs --from=builder /app/evals/rag/records ./evals/rag/records
COPY --chown=nextjs:nodejs --from=builder /app/evals/rag/sets ./evals/rag/sets
COPY --chown=nextjs:nodejs --from=builder /app/evals/cost-meter ./evals/cost-meter
# The committed Inspect records and the task set they answer, read from disk by
# `readCommittedInspectEvidence` in src/app-layer/services/inspect-evidence.ts
# at `process.cwd()` when an agent's Coverage tab cites its engine's record
# (Inspect Phase 2.1). Without them the tab says no record covers the engine,
# which fails closed and so would read as an unevaluated engine rather than a
# missing file. Data only: no Python and no harness code is copied.
# tests/guardrails/catalogue-reaches-production.test.ts derives each path from
# that read and fails until its line exists.
COPY --chown=nextjs:nodejs --from=builder /app/evals/inspect/records ./evals/inspect/records
COPY --chown=nextjs:nodejs --from=builder /app/evals/inspect/task-set.json ./evals/inspect/task-set.json
# Prisma 7 — connection URL config moved out of `datasource db {}`
# in `prisma/schema/base.prisma` into `prisma.config.ts`. The CLI
# (`prisma migrate deploy` from the entrypoint) reads URLs from
# this file. Without it, deploy fails with
# "datasource.url property is required in your Prisma config file".
COPY --chown=nextjs:nodejs --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --chown=nextjs:nodejs --from=builder /app/scripts/entrypoint.sh ./scripts/entrypoint.sh
# The compiled BullMQ worker + scheduler bundles — run by the
# `worker` compose service, a separate process from `next start`.
COPY --chown=nextjs:nodejs --from=builder /app/dist ./dist

# Ensure entrypoint is executable and upload dir exists.
#
# The copies above carry `--chown=nextjs:nodejs`, so only the two
# directories themselves are chowned here, NOT RECURSIVELY (#6178). A
# `chown -R /app` in its own layer rewrote every file under `/app` into that
# layer, which stored all of `.next` and `node_modules` a second time:
# 5.7 GiB of the image, measured on 2026-12-08. `/app` itself stays
# writable by `nextjs` for anything Next creates at its top level.
RUN chmod +x ./scripts/entrypoint.sh && \
    mkdir -p /data/uploads && \
    chown nextjs:nodejs /app /data/uploads

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# Which build this is (#4477). The publish workflow passes the commit the
# image is built from, and the health probes report it as `version`, so a
# deploy can be confirmed from outside the VM. Declared last so a new commit
# invalidates no earlier layer. A build without the argument (CI's Docker
# Build, a local build) reports `dev`.
ARG BUILD_SHA
ENV BUILD_SHA=$BUILD_SHA

ENTRYPOINT ["./scripts/entrypoint.sh"]
