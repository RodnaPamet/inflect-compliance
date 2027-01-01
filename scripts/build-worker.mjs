/**
 * Build the standalone BullMQ worker + scheduler entrypoints.
 *
 * The worker and scheduler run as separate processes from the
 * Next.js server (see `docker-compose.prod.yml` `worker` service).
 * The production image is dev-dependency-pruned, so it cannot run
 * the TypeScript sources directly via `tsx`. This script bundles
 * each entrypoint — with all its `src/` imports inlined — into a
 * single self-contained `.mjs` file under `dist/`. node_modules
 * stay external (resolved at runtime from the pruned production
 * `node_modules`), so every package the bundle imports MUST be a
 * production `dependency`, not a `devDependency`.
 *
 * Output: `dist/worker.mjs`, `dist/scheduler.mjs`, `dist/a2a-grpc.mjs`, `dist/collab.mjs`, …
 * Run:    `node scripts/build-worker.mjs`  (npm script: `build:worker`)
 */
import { build } from 'esbuild';

const common = {
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    // Keep every node_modules package external — resolved at runtime
    // from the production node_modules. Only first-party `src/` +
    // `scripts/` code is inlined into the bundle.
    packages: 'external',
    // Resolves the `@/*` and `@dub/*` path aliases.
    tsconfig: 'tsconfig.json',
    logLevel: 'info',
    // ═══ THE CJS SHIMS ESM DOES NOT HAVE ═══
    //
    // esbuild emits `import.meta` helpers for ESM, but `require`, `__filename`
    // and `__dirname` simply do not exist there. This banner supplies all
    // three, for any inlined module that reaches for them.
    //
    // It used to supply only `require`, while this comment claimed it supplied
    // `__dirname` too — so a reader checking whether `__dirname` was safe in
    // worker-reachable code found a comment saying yes. It was not:
    // `dist/worker.mjs` USED it once and DEFINED it zero times (#3611), and
    // the one use is at module scope, so importing that module threw a
    // ReferenceError and took every export in it with it.
    //
    // What that cost: `legacy-reconcile` adjudicates behind a try/catch whose
    // comment explains that adjudication must never fail a completed run —
    // correct, and exactly what turned this into a `warn` line nobody chased.
    // Every RESOLVED reconcile logged "adjudication failed, run stands" with
    // `__dirname is not defined`, for the life of the ESM bundle.
    //
    // ═══ WHAT `__dirname` RESOLVES TO HERE, WHICH IS NOT WHAT IT LOOKS LIKE ═══
    //
    // The BUNDLE's directory — `dist/` — not the source module's. That is the
    // right answer for `require` and the wrong one for anything resolving a
    // path relative to its own source file. The only such caller today is
    // `EVALUATION_DIR` in `ai/identity-match/evaluation-record.ts`, whose
    // `evaluations/` directory sits beside the SOURCE and is not copied into
    // `dist`. So the import now succeeds and `listEvaluationRecordFiles()`
    // returns `[]` from a directory that does not exist, which it already
    // handles explicitly.
    //
    // That is a deliberate choice rather than an oversight, and it is written
    // down at the other end too: the worker does not read evaluation records.
    // The canary check that consumes them runs in CI, from source, where
    // `__dirname` is the source directory. Making the worker able to read them
    // would mean copying `evaluations/` into `dist` and keeping that in step,
    // for a consumer that does not exist.
    banner: {
        js:
            "import { createRequire as __createRequire } from 'module';"
            + "import { dirname as __nodeDirname } from 'path';"
            + "import { fileURLToPath as __nodeFileURLToPath } from 'url';"
            + "const require = __createRequire(import.meta.url);"
            + "const __filename = __nodeFileURLToPath(import.meta.url);"
            + "const __dirname = __nodeDirname(__filename);",
    },
};

await build({
    ...common,
    entryPoints: ['scripts/worker.ts'],
    outfile: 'dist/worker.mjs',
});
await build({
    ...common,
    entryPoints: ['scripts/scheduler.ts'],
    outfile: 'dist/scheduler.mjs',
});
// The A2A gRPC listener (#6124): its own container, `a2a-grpc`, which runs
// `node dist/a2a-grpc.mjs`. It reads the vendored proto from disk at
// `vendor/a2a-proto`, which the Dockerfile copies into the image.
await build({
    ...common,
    entryPoints: ['scripts/a2a-grpc.ts'],
    outfile: 'dist/a2a-grpc.mjs',
});
// The PM module's collaboration server (Islestone module A25): its own
// container, `collab`, which runs `node dist/collab.mjs`.
await build({
    ...common,
    entryPoints: ['scripts/collab.ts'],
    outfile: 'dist/collab.mjs',
});
// The A2A listener's container healthcheck: one real gRPC call it refuses before
// the core is asked (scripts/a2a-grpc-healthcheck.ts). `docker-compose.prod.yml`
// runs it as `node dist/a2a-grpc-healthcheck.mjs`.
await build({
    ...common,
    entryPoints: ['scripts/a2a-grpc-healthcheck.ts'],
    outfile: 'dist/a2a-grpc-healthcheck.mjs',
});
// Container healthcheck for the `worker` service (#2745). Bundled rather than
// run from source because the runner image carries no source tree, and
// `docker-compose.prod.yml` invokes it as `node dist/worker-healthcheck.mjs`.
// If this entry is removed the compose healthcheck silently fails every probe
// and the container is marked unhealthy forever — `worker-heartbeat-wiring`
// pins the pair.
await build({
    ...common,
    entryPoints: ['scripts/worker-healthcheck.ts'],
    outfile: 'dist/worker-healthcheck.mjs',
});
// Self-assessment library seeder — run from the container entrypoint after
// `prisma migrate deploy` so the NIS2 gap + AI-gov question sets (global
// reference tables, not carried by migrations) self-heal on every deploy.
// The fixture JSON is inlined into the bundle at build time.
await build({
    ...common,
    entryPoints: ['scripts/seed-self-assessments.ts'],
    outfile: 'dist/seed-self-assessments.mjs',
});
// Global policy-template library seeder — run from the entrypoint after
// migrate deploy so the template library (ciso-toolkit + imported + IC-original
// gap-fill) self-heals on every deploy. Fixture JSON inlined at build time.
await build({
    ...common,
    entryPoints: ['scripts/seed-policy-templates.ts'],
    outfile: 'dist/seed-policy-templates.mjs',
});
// Fixture-backed risk-template seeder (FINOS AIGF risks) — same shape as the
// policy-template seeder above. Fixture JSON inlined at build time.
await build({
    ...common,
    entryPoints: ['scripts/seed-risk-templates.ts'],
    outfile: 'dist/seed-risk-templates.mjs',
});

await build({
    ...common,
    entryPoints: ['scripts/seed-control-template-tasks.ts'],
    outfile: 'dist/seed-control-template-tasks.mjs',
});

await build({
    ...common,
    entryPoints: ['scripts/seed-framework-catalogs.ts'],
    outfile: 'dist/seed-framework-catalogs.mjs',
});

// Library + mapping-set sync — runs from the entrypoint after the catalogue
// seed. Unlike the seeders above it inlines app code (the library importer and
// its delta propagation), and it reads the YAML from disk rather than having it
// inlined: the Dockerfile copies src/data/libraries into the image, and the
// script passes that directory explicitly because `__dirname` here is `dist/`.
await build({
    ...common,
    entryPoints: ['scripts/sync-framework-libraries.ts'],
    outfile: 'dist/sync-framework-libraries.mjs',
});

// Runs after the two seeders above: fills the checklist of an already-installed
// template task from the steps its template now carries.
await build({
    ...common,
    entryPoints: ['scripts/backfill-task-checklists.ts'],
    outfile: 'dist/backfill-task-checklists.mjs',
});

await build({
    ...common,
    entryPoints: ['scripts/decrypt-legacy-dsr-fields.ts'],
    outfile: 'dist/decrypt-legacy-dsr-fields.mjs',
});

await build({
    ...common,
    entryPoints: ['scripts/catalog-check.ts'],
    outfile: 'dist/catalog-check.mjs',
});
// Built-in vendor-assessment questionnaire seeder — run from the entrypoint
// after migrate deploy so the Supplier Due Diligence + Supplier Security
// Assessment templates (RLS-tenant-scoped, seeded per-tenant) self-heal on
// every deploy. Fixture JSON inlined at build time.
await build({
    ...common,
    entryPoints: ['scripts/seed-vendor-questionnaires.ts'],
    outfile: 'dist/seed-vendor-questionnaires.mjs',
});

// The DSAR erasure command (#5940). Run in the `app` container by the
// `dsar-erase-preflight` / `dsar-erase` VM apply actions
// (`deploy/vm-apply/remote.sh`) as `node dist/dsar-erase.mjs --due`; the image
// carries no source tree and no `tsx`, so it ships bundled like the rest.
await build({
    ...common,
    entryPoints: ['scripts/dsar-erase-main.ts'],
    outfile: 'dist/dsar-erase.mjs',
});

// Turns the organization named in it into an audit firm. Run in the `app`
// container by the `audit-firm-preflight` / `audit-firm` VM apply actions.
await build({
    ...common,
    entryPoints: ['scripts/audit-firm-main.ts'],
    outfile: 'dist/audit-firm.mjs',
});

// The ERP switch for one named workspace, run by the `erp-on` action of
// `VM apply` in the app container; see scripts/erp-on.ts.
await build({
    ...common,
    entryPoints: ['scripts/erp-on-main.ts'],
    outfile: 'dist/erp-on.mjs',
});

// The knowledge backfill command: offers the index the policy versions and
// evidence files stored before it was turned on. Run by the
// `knowledge-backfill*` VM apply actions in a one-off container of the `worker`
// service, never inside the running worker: the two do not fit in its memory.
await build({
    ...common,
    entryPoints: ['scripts/knowledge-backfill-main.ts'],
    outfile: 'dist/knowledge-backfill.mjs',
});

// The command that encrypts values which begin with an envelope prefix and are
// not envelopes (docs/epic-b-encryption.md, "Values that begin with a prefix").
// Run by hand in the `worker` container as
// `node dist/seal-prefixed-text.mjs [--confirm]`.
await build({
    ...common,
    entryPoints: ['scripts/seal-prefixed-text-main.ts'],
    outfile: 'dist/seal-prefixed-text.mjs',
});

// The files bucket's check. Run by the `VM check` action `file-store`, in a
// one-off container of the `worker` service (`deploy/vm-check/remote.sh`).
await build({
    ...common,
    entryPoints: ['scripts/file-store-probe-main.ts'],
    outfile: 'dist/file-store-probe.mjs',
});

// Moving stored files from the server's disk to the files bucket. Run by the
// `VM apply` actions `files-copy`, `files-rows` and `files-remove-local`, in a
// one-off container of the `worker` service (`deploy/vm-apply/remote.sh`).
await build({
    ...common,
    entryPoints: ['scripts/files-to-bucket-main.ts'],
    outfile: 'dist/files-to-bucket.mjs',
});

console.log('✓ built dist/files-to-bucket.mjs + dist/file-store-probe.mjs + dist/seal-prefixed-text.mjs + dist/knowledge-backfill.mjs + dist/dsar-erase.mjs + dist/audit-firm.mjs + dist/erp-on.mjs + dist/worker.mjs + dist/scheduler.mjs + dist/a2a-grpc.mjs + dist/a2a-grpc-healthcheck.mjs + dist/collab.mjs + dist/seed-self-assessments.mjs + dist/seed-policy-templates.mjs + dist/seed-risk-templates.mjs + dist/seed-vendor-questionnaires.mjs + dist/seed-control-template-tasks.mjs + dist/seed-framework-catalogs.mjs + dist/sync-framework-libraries.mjs + dist/backfill-task-checklists.mjs + dist/decrypt-legacy-dsr-fields.mjs + dist/catalog-check.mjs');
