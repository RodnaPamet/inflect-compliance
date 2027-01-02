/**
 * Jest configuration — multi-project split.
 *
 *   `node` project: the existing 10,031-test suite (unit / integration /
 *     guards / ratchets) — runs under node, no DOM. Keeps the fast
 *     source-contract + backend tests isolated from the heavier jsdom
 *     boot.
 *
 *   `jsdom` project (Epic 55 hardening pass): real React render tests
 *     for the shared UI primitives. Scoped to `tests/rendered/**` so the
 *     existing suite continues to run under node with no behavioural
 *     change. Adds `@testing-library/react` + `@testing-library/jest-dom`
 *     + `jest-axe` for accessibility checks.
 *
 * Coverage settings live on the node project since the jsdom project
 * covers only the UI layer which has its own contract.
 */

// GAP-04 — post NextAuth v4 migration the ESM transform allowlist
// is much shorter. v4 ships as CJS so `next-auth` itself doesn't
// need transforming. The remaining entries (`jose`, `preact`,
// `preact-render-to-string`) are kept because they're transitive ESM
// deps of providers that v4 still pulls in (e.g. JWT signing via
// jose). `oauth4webapi` and `@auth/*` were v5-specific and can be
// dropped from the allowlist.
//
// `marked` is pure ESM since v6 (v18 ships only lib/marked.esm.js with
// `type: module` + no CJS entry), so `@/lib/policy/policy-content` —
// which imports it — must be transformed for the CJS node test project.
//
// The htmlparser2 cluster (2026-08 production bump). `sanitize-html`
// 2.17.6 raised its dep to `htmlparser2: ^12`, and npm installs that as
// a NESTED tree under node_modules/sanitize-html/node_modules/. Every
// member of it is `"type": "module"` with an `import`-first entry:
// htmlparser2@12, domhandler@6, domutils@4, dom-serializer@3,
// domelementtype@3, entities@8.
//
// BOTH the outer and inner package names are required, and it is worth
// knowing why. `transformIgnorePatterns` is an UNANCHORED regex tested
// against the whole path, so for
//   node_modules/sanitize-html/node_modules/htmlparser2/dist/index.js
// it first tries to match at the OUTER `node_modules/`. If the outer
// package is not allowlisted, the negative lookahead succeeds there, the
// pattern matches, and the file is ignored — no matter what the inner
// package is called. Naming only `htmlparser2` therefore fixes nothing;
// naming only `sanitize-html` fixes nothing either, because the engine
// then matches at the inner `node_modules/htmlparser2/`. Both must be
// listed so no position in the path matches.
// (`sanitize-html`'s own index.js is still CJS; it is here purely to
// stop the outer segment from matching.)
//
// Symptom without this: every suite transitively reaching
// `@/lib/security/sanitize` (the Epic C.5 sanitisation path — control-test,
// finding, policy usecases) dies with "Cannot use import statement outside
// a module", reported against sanitize-html/index.js:1 — the frame that
// required the ESM module, not the module at fault.
//
// TEST-HARNESS break only: `Build`, `Docker Build`, `Trivy` and `E2E` were
// all green on the same commit, i.e. Next handles the ESM entries fine at
// build and runtime.
//
// The TanStack Table cluster (2026-09, v8 → v9). v8 shipped a CJS build;
// v9 is ESM-ONLY — `@tanstack/react-table` and `@tanstack/table-core` are
// both `"type": "module"` with an `exports` map that has no `require`
// condition and no `main`, so Jest's CJS runtime cannot load them at all.
// Symptom without this: every suite that reaches `@/components/ui/table`
// at RUNTIME dies with "Must use import to load ES Module", reported
// against `src/components/ui/table/table.tsx` — the frame that imported
// it, not the module at fault. Type-only importers are unaffected (the
// import is erased), which is why the source-contract suites stayed green
// while 11 of the 15 rendered table suites failed to run.
//
// Only these two. `@tanstack/react-store` and `@tanstack/store` come along
// as new transitive deps of v9 but ship DUAL builds (`exports.require` →
// `dist/index.cjs`), so Jest resolves them to CommonJS and transforming
// them would be wasted work.
//
// The fontkit cluster (2026-11, pdfkit 0.20 → 0.21). pdfkit 0.21 moved to
// `fontkit@3`, `linebreak@2` and `@noble/{ciphers,hashes}@2`, each
// `"type": "module"` with no `require` condition, and so are fontkit's own
// `brotli`, `dfa`, `unicode-properties` and `unicode-trie`. (`restructure`
// and `fflate` ship CJS entries and need nothing.) `unicode-properties` also
// reads its data through `import.meta.url`, which no CommonJS transform can
// express, so its `#binary-trie` import is mapped to a shim in each project
// (tests/setup/unicode-properties-binary-trie.js). Symptom without this: every
// suite that reaches a PDF report dies with "Must use import to load ES
// Module", reported against `src/lib/reports/pdf/*` — the frame that imported
// pdfkit. TEST-HARNESS break only: plain Node 24 loads pdfkit through native
// `require(esm)`, and `pdfkit` is in `serverExternalPackages`, so production
// requires it exactly that way.
//
// The upload cluster (2026-12, Islestone module A31a). `file-type` with the
// tokenizers it reads through, and `@tus/server` with its file store and its
// request adapter (`srvx`), are ESM only. The product loads both by a dynamic
// import; compiled for Jest that is a `require`.
//
// The workbook cluster (2026-12, write-excel-file 4.1.1 → 4.1.23). Its Node entry
// writes the archive through `archiver-node`, whose CommonJS build requires these,
// each ESM only. Production requires them the same way, through Node 24's
// `require(esm)`.
const ESM_TRANSFORM_ALLOW_LIST =
    'jose|preact|preact-render-to-string|marked' +
    '|sanitize-html|htmlparser2|domhandler|domutils|dom-serializer|domelementtype|entities' +
    '|@tanstack/(?:react-table|table-core)' +
    '|fontkit|brotli|dfa|unicode-properties|unicode-trie|linebreak|@noble/(?:ciphers|hashes)' +
    '|file-type|strtok3|token-types|uint8array-extras|@tokenizer/inflate|@borewit/text-codec|@tus/(?:server|file-store|utils)|srvx' +
    '|is-stream|zip-stream|compress-commons|crc32-stream';

/**
 * Where the `@svar-ui/*` packages are installed, for the jsdom project's
 * mapping. Resolved by Node from a file the package does export (never spelled
 * `<rootDir>/node_modules/…`: a worktree checkout has none of its own; see the
 * react-grid-layout note), up from `react-gantt/dist/index.css` to the scope.
 */
const SVAR_SCOPE_DIR = require('node:path').resolve(require.resolve('@svar-ui/react-gantt/style.css'), '../../..');

// ─── Coverage thresholds ─────────────────────────────────────────────
//
// Single source of truth for the coverage floors. Loaded here so the
// repo has ONE place where the numbers live; the CI gate reads the
// SAME file. Jest itself enforces none of it: a per-project
// `coverageThreshold` never reaches the globalConfig bucket the
// enforcement path reads, so the run exits 0 even when observed
// coverage is 9% against a 99% floor. See
// docs/implementation-notes/2026-04-27-gap-15-coverage-enforcement.md
// for the empirical proof (measured on jest 29.7.0; re-verified on the
// installed 30.4.2 — `globalConfig.coverageThreshold` is `undefined`).
//
// Enforcement is `scripts/check-merged-coverage.ts`, run once over the
// merged coverage artifacts by the `Coverage (≥60%)` CI job — one per
// `Test` shard, plus `Ratchets` and `Flue`. How many it expects is the
// trailing argument to that script in .github/workflows/ci.yml; read it
// there, since a number restated here goes stale (this said "four").
// The shards pass no threshold flag at all. Writing the values here gives
// `npm run test:coverage` the documented numbers in its summary; they
// do not fail that run.
const coverageThresholds = require('./jest.thresholds.json');

// ─── Coverage scope (shared across both projects) ────────────────────
//
// Three coverage keys, three different homes. Jest's `groupOptions`
// splits normalised options into a globalConfig bucket and a
// projectConfig bucket, and a key written to the wrong bucket is not an
// error — it is silently ignored. Verified against the installed jest
// (30.4.2) with `npx jest --showConfig`:
//
//   collectCoverageFrom        → global   (top-level `module.exports`)
//   coverageThreshold          → global   (but see below — it is set on
//                                          the node project on purpose,
//                                          where it does NOT enforce)
//   coveragePathIgnorePatterns → project  (both project blocks)
//
// `coverageThreshold` is the one deliberate exception. It sits on the
// node project as documentation, and `npx jest --showConfig` reports
// `globalConfig.coverageThreshold === undefined` as a result — so Jest
// enforces nothing and `scripts/check-merged-coverage.ts` is the gate.
// That is intentional: each CI coverage artifact holds only a slice of
// the suite (one Test shard, or the Ratchets or Flue job), so a
// per-shard threshold would compare a fraction of the coverage against
// floors calibrated on all of it. The floors are checked once, on the
// merged total. `tests/guards/coverage-config-resolution.test.ts`
// pins all three placements.
//
// The scope itself is below, and the top-level `collectCoverageFrom` in
// `module.exports` carries the full story of why it lives there.
const sharedCollectCoverageFrom = [
    'src/app-layer/**/*.ts',
    'src/lib/**/*.ts',
    // `.tsx` under these two roots is server-adjacent library code, not the
    // UI surface: context providers (`tenant-context-provider`,
    // `org-context-provider`), the keyboard-shortcut hook, and the canvas
    // context/overlay modules. They were inside the measured set before the
    // scope was declared — `./src/lib/` earned its functions floor partly on
    // them — so dropping them now would be a silent regression in what the
    // floor covers. `src/components/**` and `src/app/**` remain out entirely.
    'src/app-layer/**/*.tsx',
    'src/lib/**/*.tsx',
    '!src/**/*.d.ts',
    '!src/**/types.ts',
    // Co-located tests are not production code. The node project excludes
    // `src/**/__tests__/` from its testMatch, which means Jest does not
    // recognise them as tests here and would otherwise instrument them as
    // SOURCE — `src/lib/controls/__tests__/control-taxonomy.test.ts` entered
    // the report at 0% and dragged `./src/lib/` down by its 63 statements.
    '!src/**/__tests__/**',
    '!src/**/*.test.ts',
    '!src/**/*.test.tsx',
];

/** @type {import('jest').Config} */
const nodeProject = {
    displayName: 'node',
    preset: 'ts-jest',
    testEnvironment: 'node',
    // NOTE: the default test timeout is set via `jest.setTimeout()` in
    // the setupFilesAfterEnv files below — Jest ignores a project-level
    // `testTimeout`, so it MUST go through a setup file (or root config).
    setupFiles: ['<rootDir>/jest.setup.js'],
    // - `jsdom-shims.ts` covers the handful of node-project tests that
    //   opt into jsdom via per-file `@jest-environment jsdom`
    //   directives. Safe to load in pure-node tests too (feature-
    //   detects `window`).
    // - `disconnect-after-suite.ts` registers a global `afterAll` that
    //   closes the `prismaTestClient()` singleton. Without it Jest
    //   workers exit via forceExit (see the "failed to exit
    //   gracefully" warning).
    setupFilesAfterEnv: [
        '<rootDir>/tests/setup/jsdom-shims.ts',
        '<rootDir>/tests/setup/disconnect-after-suite.ts',
        '<rootDir>/tests/setup/exit-code.ts',
    ],
    globalSetup: '<rootDir>/tests/setup/globalSetup.ts',
    globalTeardown: '<rootDir>/tests/setup/teardown.ts',
    moduleNameMapper: {
        '^@/env$': '<rootDir>/tests/mocks/env.ts',
        // Both env modules take the same mock (#4764). `@t3-oss/env-nextjs`
        // is ESM-only and these projects require CommonJS, so a suite that
        // reaches EITHER real module fails to load at all — which is how
        // the client split first broke `notifications-bell-behaviour`. The
        // mock's Proxy answers any key from `process.env`, so one serves
        // both; a new mapper must be added in all THREE projects below.
        '^@/env-client$': '<rootDir>/tests/mocks/env.ts',
        // unicode-properties (pdfkit → fontkit 3): see the fontkit cluster
        // note at ESM_TRANSFORM_ALLOW_LIST.
        '^#binary-trie$': '<rootDir>/tests/setup/unicode-properties-binary-trie.js',
        // `@inflect/ui` resolves through the workspace symlink for tsc, but
        // jest-resolve does NOT honour an `exports` ARRAY fallback: measured at
        // #3046 step 2b, `@inflect/ui/lib/cn` (arm 1, `./src/*.ts`) resolves and
        // `@inflect/ui/components/ui/icons/sort-order` (arm 2, `./src/*.tsx`)
        // fails with "Cannot find module". §5.6 of the design doc predicted no
        // mapper would be needed; that is true only for the first arm. Mapping
        // it here hands extension resolution back to jest, which tries both.
        '^@inflect/ui/(.*)$': '<rootDir>/packages/ui/src/$1',
        '^@/(.*)$': '<rootDir>/src/$1',
    },
    testMatch: ['**/*.test.ts', '**/*.test.js'],
    testPathIgnorePatterns: [
        '<rootDir>/.next/',
        '<rootDir>/node_modules/',
        // `.claude/` is gitignored (`.gitignore:136`) and
        // `.claude/worktrees/<id>/` holds a FULL checkout of the repo —
        // every test file, twice. Without this Jest discovers both copies,
        // reports `jest-haste-map: duplicate manual mock found`, and fails
        // under test names that no longer exist in the working tree. It
        // never bites CI (no worktrees there), so the cost lands entirely
        // on whoever is using them. `<rootDir>/` anchors it: running FROM a
        // worktree still excludes worktrees nested under it, and never the
        // worktree's own tests.
        '<rootDir>/.claude/',
        // #3046 step 3a — the jsdom project owns co-located package tests.
        // This project's `**/*.test.ts` WOULD match a `.test.ts` under
        // `packages/*/src/**/__tests__/`, and the `src/.*/__tests__/` exclusion
        // further down does not cover a `packages/ui/src/...` path. Without this
        // such a file runs under the node environment, where an RTL render has no
        // DOM. Today's moved test is `.tsx`, which this project cannot match
        // anyway — the entry closes the gap before the first `.ts` one exists.
        '<rootDir>/packages/[^/]+/src/.*/__tests__/',
        '<rootDir>/tests/e2e/',
        '<rootDir>/tests/rendered/',
        // Runs under the `flue` project below, which resolves ESM-only
        // packages. Left here it fails at RESOLUTION ("Cannot find module
        // '@flue/runtime'"), not at transform.
        '<rootDir>/tests/flue/',
        '<rootDir>/dub-reference/',
        // ── Ratchets: the source scans, which belong to `scan` ──
        //
        // `tests/guards/`, `tests/guardrails/` and `tests/contracts/` are
        // readFileSync + regex over source text. They were never excluded
        // here, so `jest --shard=K/N` ran all of them AND the ratchet job ran
        // them again as two more Jest boots, each re-shelling `prisma migrate
        // deploy` — the same files executed twice.
        //
        // Excluding them here was first done under `JEST_SKIP_RATCHETS=1`, so
        // one config could serve both jobs: the ratchet job ran this same
        // config with the flag UNSET and explicit paths. That is what made the
        // cost — with the flag unset these 810 files landed in THIS project and
        // inherited its `globalSetup`, which refuses when the shared test
        // database is behind the branch's migrations. Correct for anything
        // opening a connection, wrong for 809 of these: measured, exactly ONE
        // (`rls-coverage`) connects. It cost a human hand-off per session per
        // migration to run scans that only read files off disk.
        //
        // UNCONDITIONAL since #4395, with the three directories owned by the
        // `scan` project below, which carries no `globalSetup`. The exclusion
        // and `scan`'s `testMatch` are now complements of one another, and
        // `tests/guardrails/coverage-gate-population.test.ts` is what holds
        // them to that: a directory dropped here must reappear there, or those
        // files run nowhere.
        '<rootDir>/tests/guards/',
        '<rootDir>/tests/contracts/',
        // …except the one that needs the database, which stays HERE, where
        // `globalSetup` provisions the per-worker databases it queries.
        // Negative lookahead rather than moving the file: six other suites and
        // CLAUDE.md reference it by path.
        '<rootDir>/tests/guardrails/(?!rls-coverage\\.test\\.ts)',
        // Epic 67 — co-located UI hook tests live next to the hook
        // (`src/components/ui/hooks/__tests__/`) but require jsdom
        // (RTL render, real React lifecycle). Excluded from the node
        // project so they run exclusively under the jsdom project's
        // testMatch.
        '<rootDir>/src/.*/__tests__/',
        // ── H3-3 integrations stress suite (JEST_STRESS=1 to opt IN) ──
        //
        // Excluded by default because these are minutes-long, DB-backed, and
        // bind real sockets — they belong to the scheduled `Integration Stress`
        // workflow, not to the PR shards.
        //
        // An env opt-in rather than a separate Jest project on purpose:
        // `tests/guards/coverage-config-resolution.test.ts` requires every
        // resolved project to carry `coveragePathIgnorePatterns` containing
        // `/tests/`, and adding a third project means satisfying that for a
        // suite whose coverage is meaningless.
        ...(process.env.JEST_STRESS === '1' ? [] : ['<rootDir>/tests/stress/']),
        // The PM module's perf run reads the seeded database, never a worker
        // database: its own config, `jest.pm-perf.config.js` (Islestone module
        // map, F3).
        '<rootDir>/tests/pm-perf/',
        // The inventory work at a million items (Infleqt Audit 7H): it takes minutes and measures time, so it
        // runs only when asked, `npm run test:inventory-volume`, against the test database, as the stress suite does.
        ...(process.env.JEST_INVENTORY_VOLUME === '1' ? [] : ['<rootDir>/tests/inventory-volume/']),
    ],
    // Companion to the `.claude/` entry above. `testPathIgnorePatterns`
    // stops Jest RUNNING the worktree copies; the haste map crawls
    // independently of it and still finds them, which is where
    // `jest-haste-map: duplicate manual mock found: next-intl` comes from —
    // and a duplicate manual mock is not a warning to live with, it makes
    // which mock wins nondeterministic.
    modulePathIgnorePatterns: ['<rootDir>/.claude/'],
    transform: {
        '^.+\\.(ts|tsx)$': 'ts-jest',
        // jose BEFORE the general `.js` entry below (Jest uses the first
        // pattern that matches): its minified error classes need an ES2022
        // target, or constructing one throws. See tests/setup/jose-transform.js.
        '/node_modules/jose/.+\\.js$': '<rootDir>/tests/setup/jose-transform.js',
        // Transpile the NextAuth ESM graph so middleware-importing
        // tests load without `SyntaxError: Cannot use import statement
        // outside a module`.
        '^.+\\.m?js$': 'ts-jest',
    },
    transformIgnorePatterns: ['node_modules/(?!(' + ESM_TRANSFORM_ALLOW_LIST + ')/)'],
    // Documentation only — Jest reads `collectCoverageFrom` from the
    // global config, never from a project. The load-bearing copy is at
    // the top level of `module.exports`.
    collectCoverageFrom: sharedCollectCoverageFrom,
    // A PROJECT option, unlike the two above. At the top level it is
    // dropped and the project falls back to `['/node_modules/']`.
    coveragePathIgnorePatterns: ['/node_modules/', '/.next/', '/tests/'],
    // ─── Coverage ratchet (GAP-15) ───────────────────────────────────
    //
    // POLICY: `docs/coverage-policy.md` is the risk-tiered coverage
    // policy — why each layer carries the bar it does (usecases/ and
    // policies/ are the highest-assurance tier), the end-state
    // targets, and the staged ratchet plan. The numbers below /
    // in `jest.thresholds.json` are the CURRENT FLOOR on that path.
    //
    // These thresholds do NOT enforce here. On a project block Jest
    // never reaches them (`globalConfig.coverageThreshold` stays
    // undefined — see "Coverage scope" above), so `npx jest --coverage`
    // exits 0 whatever the observed coverage. They are documentation
    // only. The floors in `jest.thresholds.json` are enforced by
    // `scripts/check-merged-coverage.ts` over the merged artifacts, in
    // the `Coverage (≥60%)` CI job — that job, not a local run, is the
    // gate (GAP-15).
    //
    //  Why this is a ratchet, not a target.
    //  The thresholds below are the CURRENT FLOOR, not aspirational
    //  numbers. The single rule: when you add tests that raise the
    //  observed coverage, lift the floor in the same PR so the gain
    //  is locked in. Never lower a floor to "make CI green" — that
    //  is the failure mode the audit caught (GAP-02). Either add the
    //  test that restores the lost coverage, or revert the change
    //  that lost it.
    //
    //  How to raise.
    //  Run `npx jest --coverage --runInBand` locally (or wait for
    //  the CI coverage job to print the summary on your PR) and set
    //  each per-path floor to ~3% below the freshly observed number.
    //  The 3% buffer absorbs run-to-run jitter from parallel-worker
    //  scheduling and the occasional skipped suite. Pick the same
    //  buffer across metrics so the ratchet moves uniformly.
    //
    //  How to add a new gated path.
    //  Drop a new key (`'./src/<area>/'`) and run coverage to seed
    //  the floor. The path-prefix match is ~exact: trailing slash
    //  matters. Only add a path if the area has reached a coverage
    //  worth defending — otherwise the floor is noise.
    //
    //  Why the global is below 60.
    //  The audit's GAP-15 originally asked for 60/60 globally. The
    //  current numbers (br=50/fn=50/ln=62/st=59) say that target is
    //  not realistic with the current scope: `src/lib/**` includes
    //  one-shot scripts, instrumentation helpers, and CLI entry
    //  points shipped intentionally without unit tests. Tightening
    //  the global to match raw averages would penalise legitimate
    //  utility code; the durable lever is per-path tightening on
    //  areas that matter (e.g. `usecases/`) PLUS the structural
    //  enforcement fix above. When a future hardening pass either
    //  trims the scope (excludes scripts) or invests in src/lib/
    //  test coverage, raise the global toward 60.
    //
    //  What kinds of usecase tests count for the floor.
    //  The Wave 1-4 tests (`docs/implementation-notes/2026-04-25-
    //  gap-02-usecase-ratchet.md`) establish the contract:
    //    - assertCanRead/Write/Admin gates on every privileged path
    //    - sanitisation of every free-text field BEFORE persistence
    //      (Epic D.2 / C.5) — render-time only is not sufficient
    //    - cross-tenant id rejection (notFound on a cross-tenant
    //      lookup, not silent acceptance)
    //    - audit emission per state change (action + entityType)
    //    - notFound paths exercised
    //    - idempotency where applicable (e.g. archive/unarchive)
    //    - load-bearing transition ordering (e.g. promote-before-
    //      demote in tenant-ownership transfer)
    //  Each test should name the regression class it protects in a
    //  comment so the next reader can judge whether a refactor is
    //  weakening a guard.
    // Loaded from jest.thresholds.json (single source of truth shared
    // with CI). NOT enforced from here — a project-level
    // `coverageThreshold` never reaches the globalConfig bucket Jest
    // checks. `scripts/check-merged-coverage.ts`, run once over the
    // merged shard artifacts, is the authoritative enforcement point.
    coverageThreshold: coverageThresholds,
};

/** @type {import('jest').Config} */
const jsdomProject = {
    displayName: 'jsdom',
    preset: 'ts-jest',
    testEnvironment: 'jsdom',
    // Default test timeout set via `jest.setTimeout()` in
    // tests/rendered/setup.ts (project-level testTimeout is ignored).
    setupFiles: ['<rootDir>/jest.setup.js'],
    setupFilesAfterEnv: ['<rootDir>/tests/rendered/setup.ts', '<rootDir>/tests/setup/exit-code.ts'],
    moduleNameMapper: {
        '^@/env$': '<rootDir>/tests/mocks/env.ts',
        // Both env modules take the same mock (#4764). `@t3-oss/env-nextjs`
        // is ESM-only and these projects require CommonJS, so a suite that
        // reaches EITHER real module fails to load at all — which is how
        // the client split first broke `notifications-bell-behaviour`. The
        // mock's Proxy answers any key from `process.env`, so one serves
        // both; a new mapper must be added in all THREE projects below.
        '^@/env-client$': '<rootDir>/tests/mocks/env.ts',
        // unicode-properties (pdfkit → fontkit 3): see the fontkit cluster
        // note at ESM_TRANSFORM_ALLOW_LIST.
        '^#binary-trie$': '<rootDir>/tests/setup/unicode-properties-binary-trie.js',
        // `@inflect/ui` resolves through the workspace symlink for tsc, but
        // jest-resolve does NOT honour an `exports` ARRAY fallback: measured at
        // #3046 step 2b, `@inflect/ui/lib/cn` (arm 1, `./src/*.ts`) resolves and
        // `@inflect/ui/components/ui/icons/sort-order` (arm 2, `./src/*.tsx`)
        // fails with "Cannot find module". §5.6 of the design doc predicted no
        // mapper would be needed; that is true only for the first arm. Mapping
        // it here hands extension resolution back to jest, which tries both.
        '^@inflect/ui/(.*)$': '<rootDir>/packages/ui/src/$1',
        '^@/(.*)$': '<rootDir>/src/$1',
        // Epic 41 — react-grid-layout uses the package `exports` field
        // to map `react-grid-layout/legacy` → `dist/legacy.js`. Jest's
        // CJS resolver doesn't honour subpath exports under all
        // tsconfigs, so map the subpath to the resolved file directly.
        //
        // Resolved by NODE, not spelled as `<rootDir>/node_modules/…`. This
        // config is a CommonJS module Node loads, so `require.resolve` here
        // uses Node's own resolver — which both honours the `exports` map
        // (the entire reason this mapping exists; the literal
        // `dist/legacy.js` subpath is NOT exported and would fail) and walks
        // up the directory chain. `<rootDir>` is the CHECKOUT, and a
        // `.claude/worktrees/<id>/` checkout has no `node_modules` of its
        // own, so the spelled path resolved to nothing there and every
        // rendered suite touching DashboardGrid failed for worktree users
        // while passing in CI's single checkout.
        '^react-grid-layout/legacy$': require.resolve('react-grid-layout/legacy'),
        '^react-grid-layout/css/styles\\.css$':
            '<rootDir>/tests/rendered/style-mock.ts',
        '^react-resizable/css/styles\\.css$':
            '<rootDir>/tests/rendered/style-mock.ts',
        // No tooltip mapping any more, and that is the point (#3163 retired).
        // 18 files under `src/components/ui/` reach the Tooltip primitive by a
        // RELATIVE spelling and most jsdom suites mount no `TooltipProvider`,
        // so Radix used to throw `` `Tooltip` must be used within
        // `TooltipProvider` `` for exactly those files -- and the fix was to map
        // the relative spellings to a delegate that supplied the provider.
        //
        // Keying on the SPELLING meant two components using the same primitive
        // got different test environments, invisible at the call site. The
        // primitive now supplies the provider itself when none is mounted
        // (`TooltipProviderPresent` in `src/components/ui/tooltip.tsx`), so the
        // spelling is irrelevant and `tooltip-mock.tsx` is deleted. Do not
        // reintroduce a tooltip entry here: a suite that needs particular delay
        // behaviour passes `delayDuration` to the tooltip, or mounts its own
        // provider.
        // Same problem with react-markdown directly.
        '^react-markdown$': '<rootDir>/tests/rendered/react-markdown-mock.tsx',
        // Vaul drawer crashes under React 19 (`transform.match(...)`
        // on undefined during pointer-up math). Render tests for
        // Modal etc. don't exercise drag gestures; a pass-through
        // stub keeps them decoupled. Re-evaluate when Vaul ships a
        // React 19 fix.
        '^vaul$': '<rootDir>/tests/rendered/vaul-mock.tsx',
        // The PM timeline's chart widget (Islestone module A15): the package's
        // `require` condition names `dist/index.cjs.js`, a file it does not
        // ship, so its React packages map to the ES build (see SVAR_SCOPE_DIR).
        '^@svar-ui/(react-[a-z]+)$': `${SVAR_SCOPE_DIR}/$1/dist/index.es.js`,
        // CSS and static asset stubs for jsdom.
        '\\.(css|less|scss|sass)$': '<rootDir>/tests/rendered/style-mock.ts',
        // Epic 61 — `@number-flow/react` ships a custom-element + Web
        // Animations runtime that jsdom only partially supports. The
        // mock renders the same Intl.NumberFormat output the real
        // component settles on, so card render tests can assert on the
        // formatted text deterministically.
        '^@number-flow/react$': '<rootDir>/tests/rendered/number-flow-mock.tsx',
    },
    testMatch: [
        '<rootDir>/tests/rendered/**/*.test.{ts,tsx}',
        // Epic 67 — co-located UI hook tests pattern. Establishes the
        // future home for hook-level RTL tests so they live next to the
        // hook they verify rather than under tests/rendered/. The
        // existing `tests/rendered/` location stays valid for tests
        // that span multiple primitives or pages.
        '<rootDir>/src/**/__tests__/**/*.test.{ts,tsx}',
        // #3046 step 3a — the same pattern inside the workspace package.
        //
        // Both patterns above are ANCHORED: `tests/rendered/` and `src/`. A
        // co-located hook test that moves into `packages/ui/` therefore matches
        // NEITHER project — the node project's `**/*.test.ts` cannot match a
        // `.tsx`, and this one is rooted at `src/`. Measured before adding this
        // line: `jest --listTests | grep -c use-threshold-load-more` returned
        // **0**. The test did not fail, it STOPPED RUNNING, and nothing in the
        // repo reported it.
        //
        // §5.6 predicted a wrong-ENVIRONMENT problem and recommended a
        // `testPathIgnorePatterns` entry at step 1. The real exposure is a
        // silent LOSS, and an ignore added then would have made it look handled.
        '<rootDir>/packages/*/src/**/__tests__/**/*.test.{ts,tsx}',
    ],
    testPathIgnorePatterns: [
        '<rootDir>/.next/',
        '<rootDir>/node_modules/',
        // See the node project's copy for why.
        '<rootDir>/.claude/',
    ],
    modulePathIgnorePatterns: ['<rootDir>/.claude/'],
    transform: {
        '^.+\\.(ts|tsx)$': [
            'ts-jest',
            { tsconfig: '<rootDir>/tests/rendered/tsconfig.json' },
        ],
        // Allow Jest to transpile transitively-imported ESM in
        // node_modules (react-markdown, @tiptap/*, etc.) so the shared
        // Tooltip / RichTextArea imports resolve under jsdom.
        '^.+\\.m?js$': [
            'ts-jest',
            { tsconfig: '<rootDir>/tests/rendered/tsconfig.json' },
        ],
    },
    transformIgnorePatterns: [
        // Explicitly allow ESM packages in the shared primitive graph
        // to be transformed. Everything else stays native-require.
        'node_modules/(?!(' +
            'react-markdown|' +
            'vfile|vfile-message|' +
            'unist-util-[^/]+|' +
            'mdast-util-[^/]+|' +
            'micromark[^/]*|' +
            'decode-named-character-reference|' +
            'character-entities[^/]*|' +
            'property-information|' +
            'hast-util-[^/]+|' +
            'space-separated-tokens|' +
            'comma-separated-tokens|' +
            'bail|is-plain-obj|trough|unified|' +
            'remark-[^/]+|rehype-[^/]+|' +
            '@tiptap/[^/]+|' +
            'prosemirror-[^/]+|' +
            'linkify-it|markdown-it|orderedmap|' +
            'w3c-keyname|' +
            // Epic 59 — chart platform. visx re-exports d3 modules
            // that ship as ESM; ts-jest must transform them so any
            // jsdom test importing `@/components/ui/charts` resolves
            // its full graph.
            '@visx/[^/]+|' +
            'd3-[^/]+|' +
            'internmap|delaunator|robust-predicates|' +
            // Epic 41 — react-grid-layout v2 ships ESM at the main
            // entry. Allow it through transform so the legacy
            // wrapper used by `<DashboardGrid>` resolves under jsdom.
            'react-grid-layout|react-resizable|react-draggable|' +
            // TanStack Table v9 is ESM-ONLY (no `require` condition, no
            // `main`), unlike v8 which shipped CJS. `<DataTable>` and every
            // rendered table test import it at runtime. See the longer note
            // on ESM_TRANSFORM_ALLOW_LIST above for the symptom and for why
            // @tanstack/react-store and @tanstack/store are NOT listed.
            '@tanstack/(?:react-table|table-core)|' +
            // The PM timeline's chart widget: ES builds only that load (above).
            '@svar-ui/[^/]+|' +
            // React Flow (the PM rules' flow view, which its rendered test runs for
            // real): ESM-only, no `require` condition.
            '@xyflow/[^/]+|' +
            // NextAuth v5 ships as ESM. The edge/node auth split
            // makes middleware.ts directly `import NextAuth from
            // "next-auth"`, so any unit/integration test that
            // imports middleware (cors.test.ts, auth-ratelimit.test.ts,
            // etc.) needs these transformed. Without this, the test
            // runner chokes with `SyntaxError: Cannot use import
            // statement outside a module` on next-auth/index.js.
            'next-auth|@auth/[^/]+|oauth4webapi|jose|preact|preact-render-to-string' +
            ')/)',
    ],
    // Documentation only, same as the node project's copy — the global
    // config is what Jest reads. Kept so this block states the scope
    // its incidental `src/app-layer/` + `src/lib/` hits land in.
    collectCoverageFrom: sharedCollectCoverageFrom,
    // A PROJECT option. Load-bearing here: without it the jsdom run
    // instruments `tests/setup/jsdom-shims.ts` and its siblings.
    coveragePathIgnorePatterns: ['/node_modules/', '/.next/', '/tests/'],
};

/**
 * The THIRD project: the Flue runtime, which is ESM-only.
 *
 * `@flue/runtime` publishes an `exports` map with an `import` condition and no
 * `require` one, so jest's CJS resolver fails on it with "Cannot find module"
 * — a RESOLUTION failure. `ESM_TRANSFORM_ALLOW_LIST` above addresses TRANSFORM
 * and does nothing for it, and the `moduleNameMapper` + `require.resolve`
 * trick used for `react-grid-layout` cannot work either: `require.resolve` on
 * this package throws `ERR_PACKAGE_PATH_NOT_EXPORTED`.
 *
 * SCOPED, NOT GLOBAL, and that is the design. Setting `customExportConditions`
 * on the node project would change module resolution for all 2040 test files
 * at once — every package shipping BOTH conditions could start resolving to a
 * different entry point, silently, with no diff to point at. This project
 * matches `tests/flue/**` and nothing else.
 *
 * ── HOW IT LOADS ESM: Node's own `require(esm)`, so Node 24.9 or later ──────
 *
 * The project prefers the `import` condition (`customExportConditions`) and
 * transforms nothing under `node_modules/`. Every ESM-only entry it reaches is
 * loaded by Node's native `require(esm)`, which Jest uses from Node 24.9 on:
 * `@flue/runtime`, pi-ai, and the `.mjs` side of any dual package, such as
 * `dedent`, which Jest's own test framework pulls in. CI runs Node 24, as
 * `.nvmrc` and `package.json` engines pin it.
 *
 * Under an older Node every suite failed at load with "Must use import to load
 * ES Module: …/dedent/dist/dedent.mjs". That message names neither the project
 * nor the cause, so the project's `globalSetup` (`tests/setup/flue-node-gate.js`)
 * now refuses first and says which Node it needs. Jest runs it only when a flue
 * test is selected.
 *
 * This comment used to describe the opposite approach (conditions left alone,
 * the ESM entries mapped by hand and compiled by ts-jest). The config had moved
 * on and the comment had not. The `resolveInPackage` helper that approach
 * needed was no longer called, and is gone too.
 *
 * Nothing here touches Postgres, which is also what makes it cheap enough to
 * run on every PR.
 */
const flueProject = {
    displayName: 'flue',
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/flue/**/*.test.ts'],
    testPathIgnorePatterns: ['<rootDir>/node_modules/', '<rootDir>/.claude/'],
    // The companion `node` and `jsdom` already carry, and this project did not
    // (#3633). `testPathIgnorePatterns` stops jest RUNNING the worktree copies;
    // it does not stop the haste map CRAWLING them, so every
    // `.claude/worktrees/<id>/` checkout contributed its own `__mocks__/` and
    // this project reported `duplicate manual mock found: next-intl` once per
    // worktree — 15 of them, measured, against 0 for `node` on the same tree.
    //
    // A duplicate manual mock is not only noise: jest resolves it to ONE copy,
    // chosen arbitrarily, so a flue test could take its `next-intl` mock from a
    // worktree whose branch is weeks old.
    //
    // CI never sees it. A fresh runner has no worktrees, so the warning count is
    // zero there and `Flue runtime` stays green — which is how the gap survived
    // the fix that named it.
    modulePathIgnorePatterns: ['<rootDir>/.claude/'],
    extensionsToTreatAsEsm: ['.ts'],
    moduleNameMapper: {
        '^@/env$': '<rootDir>/tests/mocks/env.ts',
        // Both env modules take the same mock (#4764). `@t3-oss/env-nextjs`
        // is ESM-only and these projects require CommonJS, so a suite that
        // reaches EITHER real module fails to load at all — which is how
        // the client split first broke `notifications-bell-behaviour`. The
        // mock's Proxy answers any key from `process.env`, so one serves
        // both; a new mapper must be added in all THREE projects below.
        '^@/env-client$': '<rootDir>/tests/mocks/env.ts',
        // unicode-properties (pdfkit → fontkit 3): see the fontkit cluster
        // note at ESM_TRANSFORM_ALLOW_LIST.
        '^#binary-trie$': '<rootDir>/tests/setup/unicode-properties-binary-trie.js',
        // `@inflect/ui` resolves through the workspace symlink for tsc, but
        // jest-resolve does NOT honour an `exports` ARRAY fallback: measured at
        // #3046 step 2b, `@inflect/ui/lib/cn` (arm 1, `./src/*.ts`) resolves and
        // `@inflect/ui/components/ui/icons/sort-order` (arm 2, `./src/*.tsx`)
        // fails with "Cannot find module". §5.6 of the design doc predicted no
        // mapper would be needed; that is true only for the first arm. Mapping
        // it here hands extension resolution back to jest, which tries both.
        '^@inflect/ui/(.*)$': '<rootDir>/packages/ui/src/$1',
        '^@/(.*)$': '<rootDir>/src/$1',
    },
    testEnvironmentOptions: { customExportConditions: ['node', 'import'] },
    // Refuses a Node older than 24.9 by name; see the docblock above.
    globalSetup: '<rootDir>/tests/setup/flue-node-gate.js',
    setupFilesAfterEnv: ['<rootDir>/tests/setup/exit-code.ts'],
    transform: {
        '^.+\\.tsx?$': ['ts-jest', { useESM: true }],
    },
    transformIgnorePatterns: ['node_modules/'],
    collectCoverageFrom: sharedCollectCoverageFrom,
    // A PROJECT option: at the top level it is dropped and the project falls
    // back to `['/node_modules/']`, which would put the test files themselves
    // in the coverage denominator. `coverage-config-resolution` asserts every
    // project carries it.
    coveragePathIgnorePatterns: ['/node_modules/', '/tests/'],
};

/**
 * `scan` — the architectural guards, guardrails and API contracts (#4395).
 *
 * `node` MINUS its database hooks, and built by spreading it rather than
 * restating it. That construction is the point: a hand-written copy was missing
 * `transformIgnorePatterns`, so the first import chain that reached an ESM-only
 * package (`drivers/index` → … → `sanitize-html`) failed with
 * `createRequireEsmError`, and it was missing both `.claude/` ignore lists and
 * `coveragePathIgnorePatterns` that `coverage-config-resolution` requires of
 * every project. Spreading means the only differences are the ones written
 * below.
 *
 * What it drops, and why that is the whole reason it exists: `globalSetup`
 * refuses to run when the shared test database is behind the branch's
 * migrations. Correct for anything that connects; wrong for these, which are
 * `readFileSync` + regex over source text. Measured: of the 810 suites in these
 * three directories, exactly ONE connects.
 *
 * That one — `tests/guardrails/rls-coverage`, which queries `pg_policies` — is
 * excluded below and runs in `node`, where `globalSetup` provisions the
 * per-worker databases it needs. `scan-project-is-database-free` keeps the
 * arrangement honest.
 *
 * `coverageThreshold` comes off in the same destructure, and it has to be
 * DELETED rather than set to `undefined`: Jest's validator tests for the key's
 * PRESENCE, so `coverageThreshold: undefined` still earns the "not supported
 * in an individual project configuration" warning. It sits on the NODE project
 * as documentation (see the coverage-scope comment above) and enforces nothing
 * anywhere; a copy here would be a second place to drift.
 * `globalConfig.coverageThreshold` stays undefined either way, which is the
 * invariant `coverage-config-resolution` pins.
 */
const {
    globalSetup: _nodeGlobalSetup,
    globalTeardown: _nodeGlobalTeardown,
    coverageThreshold: _nodeCoverageThreshold,
    ...nodeWithoutDbHooks
} = nodeProject;

const scanProject = {
    ...nodeWithoutDbHooks,
    displayName: 'scan',
    // Narrowed from node's pair: `disconnect-after-suite` closes the prisma
    // test client, and nothing here opens one, so the shims remain, and the look
    // at what a file leaves behind (`exit-code`). The shims ARE still needed:
    // `structuredClone` and friends are absent from this Node's test environment
    // and ratchets that parse fixtures use them.
    setupFilesAfterEnv: ['<rootDir>/tests/setup/jsdom-shims.ts', '<rootDir>/tests/setup/exit-code.ts'],
    testMatch: [
        '<rootDir>/tests/guards/**/*.test.ts',
        '<rootDir>/tests/guardrails/**/*.test.ts',
        '<rootDir>/tests/contracts/**/*.test.ts',
    ],
    testPathIgnorePatterns: [
        '<rootDir>/node_modules/',
        // `.claude/worktrees/<id>/` holds a full checkout, so without this the
        // project runs every ratchet twice (#3633).
        '<rootDir>/.claude/',
        // Connects to Postgres — belongs to `node`.
        'rls-coverage\\.test\\.ts',
    ],
};

module.exports = {
    projects: [nodeProject, scanProject, jsdomProject, flueProject],
    // How `--shard=K/N` divides the files. A global option, like the coverage
    // scope below. The reason is in the file.
    testSequencer: '<rootDir>/tests/setup/shard-sequencer.js',
    // Recycle a worker once its heap crosses this after a suite. Over a
    // ~1400-suite run a long-lived worker accumulates module + mock state
    // until GC stalls (or it OOMs), which surfaces as NON-deterministic
    // "passes in isolation, fails in one parallel run" flakes on whatever
    // suite happened to be in-flight (observed: framework-tree-builder,
    // observability-metrics, mailer-init-wiring — all pure/structural, i.e.
    // not their own bug). Restarting the ballooned worker keeps heaps bounded
    // and the run reproducible. Belt-and-braces with the per-worker DB
    // isolation from the flake-fix (#951).
    // ONE heap-summary block per run (#3977). Deliberately not
    // `logHeapUsage`, which appends a figure to every PASS line —
    // ~1,650 lines of noise. See the reporter's own docstring.
    //
    // On GitHub Actions each failed test also becomes an annotation on its
    // job, with the test's full title. `npm run ci:test-failures` lists those
    // annotations across recent runs on main and the merge queue, so a test
    // that fails now and then shows up as one name with a count, not as a
    // red run somebody opens and forgets. `silent: true` prints nothing but
    // the annotations: the default reporter already prints the results.
    reporters: [
        'default',
        '<rootDir>/tests/reporters/heap-summary-reporter.js',
        ...(process.env.GITHUB_ACTIONS === 'true' ? [['github-actions', { silent: true }]] : []),
    ],
    // INERT ON CI, AND THE PARAGRAPH ABOVE DESCRIBES A MECHANISM THAT DOES
    // NOT FIRE THERE (#3320). The argument above is sound for a WORKER run —
    // which is what `npm test` does locally. CI's shard step does not: it
    // invokes `jest --runInBand`, one process for all ~354 of a shard's files,
    // and there is no worker to recycle, so nothing above keeps heaps bounded
    // on the only machine that decides whether a branch merges. Jest does not
    // warn; the setting is simply never consulted.
    //
    // What actually bounds that run is the explicit V8 ceiling on the shard
    // step's `NODE_OPTIONS` (`--max-old-space-size`, 12288 since #4039, set
    // against a MEASURED peak of 10,337 MB on shard 2/6). The in-band heap is
    // observed by the heap-summary reporter wired just above, which is the
    // only thing that can see it — `workerIdleMemoryLimit` cannot, because
    // worker recycling is what it acts on.
    //
    // Kept rather than deleted, because it is live for every LOCAL worker run
    // and would be live again the day the shard step drops `--runInBand`
    // (#4033 measured that: it clears the OOM but costs ~1.8x wall-clock).
    // `tests/guards/in-band-shard-heap-bound.test.ts` asserts the ceiling this
    // comment points at is really there, so the claim cannot rot into prose.
    workerIdleMemoryLimit: '512MB',
    // forceExit DELIBERATELY OFF — Jest exits naturally once the
    // disconnect-after-suite hook in tests/setup/disconnect-after-suite.ts
    // has closed the prisma + bullmq + audit-stream singletons. With
    // forceExit:true Jest emits the "A worker process has failed to
    // exit gracefully" warning even when there's no real leak (just
    // handles that close slightly past the default grace window).
    // Without it the run is ~30% slower but the warning goes away
    // and a real future leak will hang CI immediately, surfacing it
    // for diagnosis instead of getting masked.
    forceExit: false,
    // ─── The coverage scope, and the only place Jest reads it ────────
    //
    // `collectCoverageFrom` is a GLOBAL option. `groupOptions` in
    // jest-config routes it into `globalConfig`, and both consumers
    // that matter read it from there:
    //
    //   - jest-runner/build/index.js — feeds `shouldInstrument`, which
    //     filters WHAT gets instrumented. With an empty array there is
    //     no filter at all: every non-test module a suite loads is
    //     instrumented, including `src/components/**` and `src/app/**`.
    //   - @jest/reporters `_addUntestedFiles` — the ZERO-FILL, guarded
    //     by `if (globalConfig.collectCoverageFrom.length > 0)`. With
    //     an empty array nothing is zero-filled, so a file no test
    //     imports is absent from the report rather than counted at 0%.
    //
    // A copy on a project block is written and never read — nothing in
    // `@jest/*` or `jest-*` reads `projectConfig.collectCoverageFrom`.
    // The two project-level copies below are kept only so a reader of
    // either block can see the scope; this line is the load-bearing one.
    //
    // History: GAP-15 (#48) moved this key OUT of the top level while
    // fixing the threshold half of the same bug. From then until the
    // scope fix the gate's denominator was the suite's import graph
    // rather than a declared scope — the merged report held 1491 files
    // against 758 declared, ~730 of them React. Writing the first test
    // for a page enrolled that whole file at partial coverage and
    // pushed the global ratio DOWN; on 2026-08-11 that took `main` red
    // (docs/implementation-notes/2026-08-11-coverage-gate-enrolment.md).
    // `tests/guards/coverage-config-resolution.test.ts` now asserts the
    // resolved config, so a future relocation fails a test instead of
    // silently changing what the gate measures.
    collectCoverageFrom: sharedCollectCoverageFrom,
    // NOTE: `coverageThreshold` is INTENTIONALLY on the node project
    // below, not here — see the comment block on
    // `nodeProject.coverageThreshold` for the full GAP-15 history.
    // `coveragePathIgnorePatterns` is the mirror image: it is a PROJECT
    // option, so it lives on both project blocks. At the top level it
    // resolved to nothing and both projects fell back to the default
    // `['/node_modules/']`, which is how 17 `tests/**` and 8 `scripts/**`
    // files ended up inside the gated group.
    coverageReporters: ['text-summary', 'lcov'],
};
