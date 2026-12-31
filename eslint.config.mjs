/**
 * Flat ESLint config — replaces `.eslintrc.json` after the Next 16
 * upgrade. Next 16's `eslint-config-next` ships flat config only,
 * which the legacy `.eslintrc.json` extends mechanism can't consume
 * (the deep-merge throws "Converting circular structure to JSON").
 *
 * Mirrors the rule layout from the previous `.eslintrc.json`:
 *   - default: warn on `any`, restrict deep table imports, allow
 *     described `@ts-ignore` / `@ts-expect-error`.
 *   - tests: relax `no-restricted-imports`.
 *   - `src/lib/security/**` + `src/middleware.ts`: error on `any`.
 *   - `src/app/**Client.tsx`: ban SkeletonTableRow / SkeletonDataTable
 *     imports + restrict deep table imports.
 */
import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import tsPlugin from '@typescript-eslint/eslint-plugin';
// This repo's own rules. CommonJS on purpose — see the header of
// ./eslint-rules/index.js for why `.mjs` and `.cjs` both fail here.
import localPlugin from './eslint-rules/index.js';
// The one definition of "the agentic path" — see that file's header. The guard
// at tests/guards/no-raw-prompt-logging.test.ts imports the same list, so the
// lint scope and the swept population cannot drift apart.
import { AGENTIC_PATH_GLOBS } from './eslint-rules/agentic-path.js';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// The compiler's target and exclusions, read the way tsc reads them (the file
// carries comments), so `local/regex-within-ts-target` polices the files tsc
// checks, at the target tsc checks them against, with no copied value.
const TSCONFIG = (() => {
    const file = fileURLToPath(new URL('./tsconfig.json', import.meta.url));
    const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
    if (error) throw new Error(`eslint.config.mjs: cannot read tsconfig.json: ${error.messageText}`);
    const target = String(config.compilerOptions?.target ?? '').toUpperCase();
    const year = target === 'ESNEXT' ? 9999 : target === 'ES6' ? 2015 : Number(/^ES(\d{4})$/.exec(target)?.[1]);
    if (!Number.isInteger(year)) throw new Error(`eslint.config.mjs: unrecognised tsconfig target "${target}"`);
    // A file has an extension after a name (`prisma/seed.ts`); a leading dot
    // alone is a directory (`.claude`).
    const ignores = (config.exclude ?? []).map((e) => (/[^/]\.\w+$/.test(e) ? e : `${e}/**`));
    return { targetYear: year, ignores };
})();

// The platform-wide `no-restricted-syntax` bans. A const, because a later
// block that sets `no-restricted-syntax` for its own files REPLACES this list
// there rather than adding to it, so such a block spreads it back in.
const PLATFORM_SYNTAX_BANS = [
    {
        // #3984 — the API error envelope is `{ error: { code, message } }`, so
        // a body cast to `{ error: string }` is read as `body.error` and that
        // OBJECT reaches a render path. Three pages crashed on it with React
        // error #31 ("objects are not valid as a React child"), including both
        // write-ladder admin surfaces, where a refused change is exactly when
        // the operator needs to read the reason.
        //
        // `apiErrorMessage` in `src/lib/api-error.ts` already handled this and
        // was already imported by 38 files, its docstring already describing
        // this bug and saying to always use it. Nine sites got it wrong anyway,
        // which is what an unenforced convention buys. A cast is also what hid
        // it from the compiler AND from the tests: `res.json()` is typed `any`,
        // and a fixture written to match the cast agrees with the bug rather
        // than catching it.
        //
        // The flat `{ error: 'string' }` shape does occur in the wild, so this
        // bans the CAST, not the shape — `apiErrorMessage` reads that shape
        // too, so there is no remaining reason to assert it by hand.
        selector:
            "TSAsExpression TSPropertySignature[key.name='error'] > TSTypeAnnotation > TSStringKeyword",
        message:
            'The API error envelope is { error: { code, message, requestId } }, not { error: string } — casting to the flat shape puts an OBJECT on a render path (React #31). Read it with apiErrorMessage(body, fallback) from @/lib/api-error, which narrows and handles every shape seen in the wild.',
    },
    {
        // Was tests/guards/no-inline-clipboard.test.ts (Epic 56).
        selector:
            "CallExpression[callee.object.object.name='navigator'][callee.object.property.name='clipboard'][callee.property.name=/^(writeText|write)$/]",
        message:
            'Copy through the shared primitives — useCopyToClipboard, <CopyButton> or <CopyText>. Bespoke clipboard calls lose SSR safety, the execCommand fallback, typed error reporting and the shared toast contract. See docs/tooltip-and-copy-strategy.md',
    },
    {
        // Was tests/guardrails/date-input-rollout.test.ts (Epic 58).
        selector:
            "JSXOpeningElement[name.name=/^[iI]nput$/]:has(JSXAttribute[name.name='type'][value.value=/^(date|datetime-local)$/])",
        message:
            'Use <DatePicker> (single date) or <DateRangePicker> (range) instead of a native date input — native pickers differ per browser and bypass the shared formatting. See docs/date-picker.md',
    },
];

const config = [
    ...nextCoreWebVitals,
    {
        // A suppression comment that suppresses nothing is an error, not a
        // warning. It was a warning, and over a hundred built up: some for rules
        // switched off for the file, some a line away from the finding they
        // were written for, which left that finding live and the comment
        // claiming otherwise (#4228 found ten). An unused one is also a
        // standing licence for whatever lands on that line next. Delete it,
        // or move it onto the line the rule reports.
        linterOptions: { reportUnusedDisableDirectives: 'error' },
    },
    {
        ignores: [
            '.next/**',
            // Local E2E (`scripts/e2e-local.mjs`) writes a Next build
            // to `.next-test/` (controlled by `distDir` when
            // `NEXT_TEST_MODE=1`). The chunks there are minified
            // bundler output that trip Next ESLint rules
            // (`@next/next/no-assign-module-variable` etc.) — they're
            // build artefacts, not source.
            '.next-test/**',
            // The worker, scheduler and one-shot job bundles that
            // `scripts/build-worker.mjs` writes (gitignored). esbuild inlines
            // `src/` into them, so linting them reports src's own rules
            // against a copy of src — 41 `local/require-mcp-tool-authorization`
            // errors on the inlined tool registry alone, for anyone who has
            // built the worker locally. CI never sees them; that is the gap.
            'dist/**',
            'node_modules/**',
            // Claude Code runtime state. `.claude/worktrees/<id>/` holds
            // FULL checkouts of the repo, so `eslint .` would lint every
            // source file two or three times and report violations against
            // paths that are not the repo. Gitignored since the repo
            // adopted Claude Code (`.gitignore:136`); this list is the
            // hand-maintained twin that had not caught up.
            '.claude/**',
            'coverage/**',
            'playwright-report/**',
            // Static assets served verbatim — never source. Includes the
            // vendored, minified Swagger-UI bundle under public/swagger-ui/
            // (committed; see scripts/copy-swagger-ui.js). Linting minified
            // third-party JS is pointless and slow.
            'public/**',
            // The docs site's build output, Astro's generated types and the
            // content collection the stager regenerates on every build
            // (docs/docs-site.md). Generated, never source.
            'site/dist/**',
            'site/*/dist/**',
            'site/*/.astro/**',
            'site/*/src/content/docs/**',
        ],
    },
    {
        plugins: {
            // The Next preset only registers `@typescript-eslint` for
            // its TS-specific block, so our cross-cutting rules below
            // need the plugin re-registered in scope.
            '@typescript-eslint': tsPlugin,
            // ./eslint-rules — rules this repo owns. See its README for
            // when a rule belongs here rather than in `tests/guards/`.
            local: localPlugin,
        },
        rules: {
            // React 19's `eslint-plugin-react-hooks@6+` ships a set
            // of compiler-aware rules (`set-state-in-effect`, `refs`,
            // `immutability`, `error-boundaries`) that flag real but
            // non-breaking patterns across ~140 existing call sites.
            // Migrating each is a separate epic — downgrade to warn so
            // CI is unblocked and the violations stay visible.
            'react-hooks/set-state-in-effect': 'warn',
            'react-hooks/refs': 'warn',
            'react-hooks/immutability': 'warn',
            'react-hooks/rules-of-hooks': 'warn',
            'react-hooks/error-boundaries': 'warn',
            'react-hooks/purity': 'warn',
            'react-hooks/static-components': 'warn',
            'react-hooks/use-memo': 'warn',
            'react-hooks/set-state-in-render': 'warn',
            // `findDOMNode` is deprecated but the existing ~18 call
            // sites are inside library wrappers (vaul, react-grid-
            // layout) that haven't migrated yet. Surface as warn.
            'react/no-find-dom-node': 'warn',
            // ── This repo's own rules (./eslint-rules) ──
            //
            // Bans the teardown shape that emptied tables on the shared
            // test database in #2107 / #2113 / #2114: an unguarded
            // `deleteMany` in an `afterAll` whose filter reads a bare
            // `let` fixture id. Prisma DROPS an undefined filter value,
            // so the statement becomes an unpredicated DELETE — and it
            // SUCCEEDS, so the surrounding try/catch never fires and the
            // run stays green. Fourteen sites were fixed by hand across
            // two PRs with nothing stopping the sixteenth.
            //
            // Its first full-repo run found 12 live instances in five
            // files that both hand-sweeps missed; they are guarded in the
            // same diff, so `eslint .` is back to `0 errors, 245 warnings`
            // — the warning count on main. `error`, not `warn`: the remedy
            // is one `if (…)`, and a warning would not fail CI anyway
            // (`npm run lint` passes no --max-warnings).
            'local/no-fail-open-teardown-filter': 'error',
            // Externally-published URLs come from publicBaseUrl(), never the
            // request — behind a proxy `nextUrl.host` is the internal bind
            // address, which shipped as 0.0.0.0:3000 in production webhook URLs.
            'local/no-request-derived-public-url': 'error',
            // An AgentProposal / WorkflowRun row that names no agent cannot be
            // resolved back to the register, so "which agents run here?" gets
            // two answers and the register is the one on the compliance report.
            // Same for `policyCardVersion`: without it, "what was this agent
            // allowed to do when it did that?" has only today's answer, which
            // is the wrong one exactly when somebody has edited the card.
            // Both columns are nullable (each was added to populated tables,
            // and a human-started run genuinely has neither), so the type
            // system cannot ask for them — this does. It demands the fields be
            // NAMED, not non-null: `agentId: null` and `policyCardVersion:
            // NO_POLICY_CARD` are correct values, silence is not.
            'local/require-agent-attribution': 'error',
            // `WorkflowRun.driver` is the enum `AgentDriverMode`, and a Prisma
            // client meeting a value it was not generated with fails the WHOLE
            // operation. After a rollback past a third engine, every run read
            // naming no `select` — the run store, the run list, the run page —
            // and every `update` that returns the row failed with it (#4241).
            // So every record-returning `workflowRun` call omits the column or
            // selects around it, and a reader that needs the engine reads it as
            // text. See eslint-rules/rules/no-typed-run-driver-read.js.
            'local/no-typed-run-driver-read': 'error',
            // An observable gauge is created inside `bindObservable()`, so a
            // gauge registered before initTelemetry() moves onto the real meter
            // provider when telemetry starts. Created directly, it lands on the
            // OTel API's no-op meter and exports nothing for the life of the
            // process (agent.runs.in_flight on the worker). See
            // eslint-rules/rules/observable-gauge-rebinds.js.
            'local/observable-gauge-rebinds': 'error',

            // An MCP tool DECLARES the authorization its human equivalent
            // applies and never performs its own. The funnel is the one gate;
            // a tool that can check is a tool that can skip.
            // See eslint-rules/rules/require-mcp-tool-authorization.js.
            'local/require-mcp-tool-authorization': 'error',

            // A row click that opens the row navigates through
            // `useGuardedPush()`, never `router.push()`. Under hydration load
            // the client router gets its 200 and silently drops the transition
            // (#3099, upstream vercel/next.js#99651) — the row is dead until
            // the user clicks again, and nothing logs it. The hook re-issues the
            // push once and emits the only counter we have for how often that
            // happens in production. `DataTable` cannot be the choke point
            // (`onRowClick` is also how sheets and selection toggles are wired),
            // so the obligation has to live here.
            //
            // `allowRawPush` is the written exemption list and it is EMPTY: all
            // eighteen migrated call sites went through the hook. See the rule's
            // header for what to say when adding an entry.
            // The two census options stay off — they report facts, and only
            // tests/guards/row-click-navigation-uses-the-guarded-push.test.ts
            // turns them on.
            'local/no-router-push-in-row-click': ['error', { allowRawPush: [] }],
            '@typescript-eslint/no-explicit-any': 'warn',
            '@typescript-eslint/ban-ts-comment': [
                'warn',
                {
                    'ts-ignore': 'allow-with-description',
                    'ts-expect-error': 'allow-with-description',
                },
            ],
            'no-restricted-imports': [
                'warn',
                {
                    patterns: [
                        {
                            group: ['@/components/ui/table/*'],
                            message:
                                "Import from '@/components/ui/table' (barrel) instead of deep sub-modules.",
                        },
                    ],
                },
            ],
            // ── Platform bans, migrated from source-text guards ──
            //
            // These were `readFileSync` + regex tests under tests/guards.
            // As AST selectors they survive reformatting, renaming and
            // comment edits, which the regexes did not: the date-input
            // guard needed a whole `stripComments()` helper so a migration
            // note mentioning the old widget wouldn't fail the build. An
            // AST never sees a comment.
            //
            // Allowlists are `files:` override blocks further down rather
            // than in-rule arrays, so an exemption is scoped to the file it
            // is granted to instead of being matched by path string.
            'no-restricted-syntax': ['error', ...PLATFORM_SYNTAX_BANS],
        },
    },
    {
        // Legitimate clipboard call sites: the shared primitive itself, and
        // the canvas exporters, which write an image/png ClipboardItem —
        // `useCopyToClipboard` is text-only, and widening its contract for
        // every text caller to serve one image caller is the wrong trade.
        // Both engines' exporters are listed; the tldraw one has the same
        // justification and will outlive the xyflow one at the cutover.
        //
        // #3046 step 3a — `use-copy-to-clipboard.tsx` moved into the workspace
        // package, and this is §5.8 of docs/shared-ui-package-design.md happening:
        // "an override whose glob stops matching produces no error, it just stops
        // applying". Here it produced two, because the exemption stopped covering
        // the hook and the hook's own `navigator.clipboard` calls are exactly what
        // the rule forbids everywhere else. Both paths are listed rather than the
        // `src/` one being replaced, so the override survives a batch that moves
        // the file back, and so that the next reader can see where it lives now.
        files: [
            'src/components/ui/hooks/use-copy-to-clipboard.tsx',
            'packages/ui/src/components/ui/hooks/use-copy-to-clipboard.tsx',
            'src/lib/processes/canvas-export.ts',
            'src/lib/processes/tldraw-canvas-export.ts',
        ],
        rules: { 'no-restricted-syntax': 'off' },
    },
    {
        files: [
            'tests/**/*',
            '**/*.test.ts',
            '**/*.test.tsx',
            '**/*.spec.ts',
        ],
        rules: {
            '@typescript-eslint/no-explicit-any': 'warn',
            'no-restricted-imports': 'off',
            // Scope parity with the guards these replaced: both scanned app
            // source only, never `tests/`. `eslint .` lints the whole repo,
            // so without this the migration would silently WIDEN
            // enforcement — e.g. tests/rendered/form-field.test.tsx renders
            // `<Input type="date" />` on purpose, to prove the FormField
            // primitive handles one. A migration should move a rule, not
            // quietly change what it covers.
            'no-restricted-syntax': 'off',
        },
    },
    {
        // ── The harness ladder is REPORT-ONLY (owner decision, 2026-10-17) ──
        //
        // A harness level (H0-H5) raises findings; it never gates activation or
        // a tool call. The cheapest way to break that is an import, so the
        // authority funnel may not import the ladder at all: a stale or failed
        // scan must never be able to stop a working agent. See #3660 and the
        // docblock in src/lib/agentic/harness-ladder.ts.
        files: [
            'src/lib/mcp/**/*',
            'src/lib/agentic/agent-authority.ts',
            'src/lib/agentic/agent-registration-gate.ts',
            'src/lib/agentic/agent-tool-exposure.ts',
            'src/lib/agentic/agent-credential-state.ts',
            'src/lib/agentic/autonomy-ceiling.ts',
            'src/lib/agentic/policy-card*.ts',
            'src/lib/agentic/kill-switch.ts',
            'src/lib/agentic/circuit-breaker*.ts',
            'src/app-layer/usecases/agent-registry.ts',
            'src/app-layer/usecases/workflow-runs.ts',
        ],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            group: [
                                '@/lib/agentic/harness-ladder',
                                '**/harness-ladder',
                                // Where the ladder lives since scanent #26, and
                                // the table model that imports it at run time.
                                '@rodnapamet/scanent-contract/harness-ladder',
                                '@rodnapamet/scanent-contract/harness-matrix-model',
                            ],
                            message:
                                'The harness ladder is report-only: a level raises findings and never gates a call or an activation. Do not import it into the authority funnel.',
                        },
                    ],
                },
            ],
        },
    },
    {
        // ── One construction site for Anthropic clients (Step 2a, #4148) ──
        //
        // Every Anthropic client an agent run uses comes from `clientForRun` in
        // `src/lib/agentic/tool-runner/client.ts`, which chooses it from the
        // run's residency and pins what the SDK would otherwise read from the
        // environment. So no other file under `src/` may load an
        // `@anthropic-ai/*` package; with the class importable in one file,
        // a second `new Anthropic(...)` cannot be written. `import type` stays
        // allowed. A rule rather than a `no-restricted-syntax` selector,
        // because blocks in this file replace that list for their own files.
        // See eslint-rules/rules/anthropic-client-single-seam.js.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        rules: { 'local/anthropic-client-single-seam': 'error' },
    },
    {
        // The seam itself.
        files: ['src/lib/agentic/tool-runner/client.ts'],
        rules: { 'local/anthropic-client-single-seam': 'off' },
    },
    {
        // ── Module boundaries (Inflect Business: CRM, ERP, GRC, Audit) ──
        //
        // CRM and ERP code is found by path (a `crm` / `erp` segment) and is
        // born isolated: other code reaches it only through its contract,
        // `src/lib/modules/<m>/contract`, and it reaches GRC, Audit and
        // Platform domain code in `src/app-layer/` only through the grants in
        // eslint-rules/module-boundaries.js. A rule rather than
        // `no-restricted-imports`, because several blocks in this file replace
        // that list for their own files, and because the decision depends on
        // which module the IMPORTING file belongs to.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        rules: { 'local/module-boundaries': 'error' },
    },
    {
        // ── An audit row names a person by user id only (#5950) ──
        //
        // Owner decision 2026-11-25: new audit rows carry the person's user id
        // and no e-mail address or name, in `details` and `detailsJson` alike.
        // The trail is immutable and hash-chained, so an erasure cannot remove
        // what a row says, and `detailsJson` streams to the tenant's SIEM. A
        // reader resolves the id while the person exists.
        //
        // `payloadArgs` names a wrapper whose positional argument BECOMES the
        // row's `detailsJson`; a wrapper that takes `{ detailsJson }` is
        // covered without being listed. There is no exemption list.
        // See eslint-rules/rules/no-person-identity-in-audit-payload.js.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        rules: {
            'local/no-person-identity-in-audit-payload': ['error', { payloadArgs: { emitScimAudit: 3 } }],
        },
    },
    {
        // ── One way into the vector store (Layer 4, D-L4-1 pgvector first) ──
        //
        // `src/app-layer/repositories/VectorRepository.ts` takes the tenant
        // from the request context, refuses any record carrying more than a
        // key, a content hash and a vector (D-L4-2, vectors only), and bounds
        // every read. So no other file under `src/` may load a backend under
        // `repositories/vector/`, or name the store's table in a literal.
        // See eslint-rules/rules/vector-store-single-seam.js.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        rules: { 'local/vector-store-single-seam': 'error' },
    },
    {
        // The seam and its backends.
        files: ['src/app-layer/repositories/VectorRepository.ts', 'src/app-layer/repositories/vector/**/*.ts'],
        rules: { 'local/vector-store-single-seam': 'off' },
    },
    {
        // ── One bot seam for requests to third-party websites (Web Bot Auth Phase 2) ──
        //
        // `src/lib/web-bot-auth/bot-fetch.ts` is `safeFetch` plus the bot's
        // honest User-Agent plus the deployment's request signature. So no
        // other file under `src/` may load the request signer, or carry the
        // bot's product token in a literal: a signature made elsewhere could
        // ride a request that skipped the SSRF checks.
        // See eslint-rules/rules/web-bot-auth-single-seam.js.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        rules: { 'local/web-bot-auth-single-seam': 'error' },
    },
    {
        // ── One way to sign out by hand (Infleqt Audit 7b) ──
        //
        // Numbers of a stock count can still wait on the device, so
        // `src/lib/hooks/use-sign-out.ts` asks before it signs out and clears
        // them. See eslint-rules/rules/sign-out-single-seam.js.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        rules: { 'local/sign-out-single-seam': 'error' },
    },
    {
        files: ['src/lib/hooks/use-sign-out.ts'],
        rules: { 'local/sign-out-single-seam': 'off' },
    },
    {
        // ── Boxed list rows are <ShadedRow> (owner request, 2026-11-22) ──
        //
        // Every card that lists two or more boxed rows draws each row as its
        // own shaded box, through ONE shared style with the detail-page tab
        // bar's look: `src/components/ui/shaded-row.tsx`. A hand-rolled
        // `rounded border border-border-subtle|default` row returned from a
        // `.map(...)`, or on any `<li>`, fails here. A row that carries a
        // state (a tone, a hover, a ring), a chip, a pill, a skeleton and a
        // grid tile are left alone. See eslint-rules/rules/shaded-list-rows.js.
        files: ['src/app/**/*.tsx', 'src/components/**/*.tsx'],
        ignores: ['**/__tests__/**', '**/*.test.tsx', '**/*.spec.tsx'],
        rules: { 'local/shaded-list-rows': 'error' },
    },
    {
        // ── No native checkbox / radio / range in an app page (mobile 3.6) ──
        //
        // A native `<input type="checkbox|radio|range">` is a 13-16px target
        // painted by the browser. Pages use `Checkbox`, `RadioGroup` and
        // `Slider`, which carry the 44px touch hit area and the theme. See
        // eslint-rules/rules/no-native-choice-input.js.
        // `src/components` too: a shared component draws on every page that
        // renders it, and the widget picker, the treatment-plan milestones
        // and the onboarding sovereignty step were the last native boxes.
        files: ['src/app/**/*.tsx', 'src/components/**/*.tsx', 'packages/ui/src/**/*.tsx'],
        ignores: ['**/__tests__/**', '**/*.test.tsx', '**/*.spec.tsx'],
        rules: { 'local/no-native-choice-input': 'error' },
    },
    {
        // ── An accessible name comes from the message catalogue ──
        //
        // A literal `aria-label` is English on a Bulgarian page, and nothing
        // on screen shows it (#5884: "Next review date" on the new-risk date
        // picker). See eslint-rules/rules/no-literal-aria-label.js.
        files: ['src/**/*.tsx', 'packages/ui/src/**/*.tsx'],
        ignores: ['**/__tests__/**', '**/*.test.tsx', '**/*.spec.tsx'],
        rules: { 'local/no-literal-aria-label': 'error' },
    },
    {
        // ── A text Prisma sends to LIKE is found as it is written ──
        //
        // `contains`, `startsWith`, `endsWith` and a case-insensitive `equals`
        // are LIKE patterns, and Prisma escapes nothing: `100%` found "1000
        // done", and `john_doe@…` was also `johnXdoe@…` (#6918).
        // See eslint-rules/rules/like-text-is-escaped.js.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        ignores: ['**/__tests__/**', '**/*.test.ts', '**/*.test.tsx'],
        rules: { 'local/like-text-is-escaped': 'error' },
    },
    {
        // ── An icon is spaced by its container, not a negative margin ──
        //
        // Thirty-one create buttons carried `<Plus className="-ml-0.5
        // -mr-2.5" />` in the Button's icon slot. The slot already spaces the
        // glyph with `gap-tight`; the -10 px margin cancelled it, and the plus
        // touched the label ("+Одит", #5880). This refuses a negative margin
        // on any element imported from `lucide-react` or an `icons` module.
        // See eslint-rules/rules/no-negative-margin-icon.js.
        files: ['src/**/*.tsx', 'packages/ui/src/**/*.tsx'],
        ignores: ['**/__tests__/**', '**/*.test.tsx', '**/*.spec.tsx'],
        rules: { 'local/no-negative-margin-icon': 'error' },
    },
    {
        // ── Small text is 12 px everywhere ──
        //
        // Owner decision (2026-11-23): the type scale's floor, `text-xs`, is
        // the smallest text on any page, desktop included. The sub-12 text a
        // phone audit found was always an arbitrary size written beside the
        // scale (`text-[10px]`, `text-[11px]`, #5924). See
        // eslint-rules/rules/no-sub-12px-text.js.
        files: ['src/**/*.{ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'],
        ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
        rules: { 'local/no-sub-12px-text': 'error' },
    },
    {
        // The seam and the signer it calls.
        files: ['src/lib/web-bot-auth/bot-fetch.ts', 'src/lib/web-bot-auth/sign.ts'],
        rules: { 'local/web-bot-auth-single-seam': 'off' },
    },
    {
        // ── The engine-neutral tool core imports no engine (Step 0a) ──
        //
        // `src/lib/agentic/engine-tools/` is what every engine Inflect runs
        // shares: the narrowing, the review latch and the guarded call that
        // send each tool call through the funnel. A second engine has to be
        // able to import it without importing Flue, and Flue's runtime and
        // valibot are ESM-only, so one stray import here would also drag them
        // onto the static graph `flue-esm-modules-stay-off-the-static-graph`
        // keeps them off. See docs/claude-agent-sdk-design.md, Step 0a.
        //
        // This REPLACES the base block's options for these files; the barrel
        // rule it drops is about UI table imports, which this module has none of.
        files: ['src/lib/agentic/engine-tools/**/*.ts'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            group: ['@flue/*', 'valibot', 'valibot/*', '@earendil-works/*'],
                            message:
                                'The engine-neutral tool core imports no engine. Engine-shaped code (a schema conversion, a runtime type) belongs in that engine’s own directory.',
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ['src/lib/security/**/*', 'src/middleware.ts'],
        rules: {
            '@typescript-eslint/no-explicit-any': 'error',
        },
    },
    {
        files: ['src/app/**/*Client.tsx'],
        rules: {
            'no-restricted-imports': [
                'warn',
                {
                    paths: [
                        {
                            name: '@/components/ui/skeleton',
                            importNames: ['SkeletonTableRow', 'SkeletonDataTable'],
                            message:
                                "Use DataTable's `loading` prop instead of SkeletonTableRow. See src/components/ui/table/GUIDE.md",
                        },
                    ],
                    patterns: [
                        {
                            group: ['@/components/ui/table/*'],
                            message:
                                "Import from '@/components/ui/table' (barrel) instead of deep sub-modules.",
                        },
                    ],
                },
            ],
        },
    },
    {
        // ── The auditor agent's procedures re-perform from raw rows, and write
        //    no finding (#3676) ──
        //
        // `docs/agentic-audit-procedures.md`, Re-performance: a procedure never
        // takes a stored derived figure as evidence — a `CheckResult`, an
        // `IntegrationExecution.resultJson`, a card's `actionsInWindow`, a
        // window's breaker verdict, a control-test run, or the `executedAt`
        // stamp a campaign close writes on every decided row, skipped ones
        // included. And a workpaper never writes a Finding: every exception
        // leaves as a `propose_finding` proposal a person decides, so no
        // finding write, no finding usecase or repository, and no other propose
        // tool. The behavioural half is tests/integration/audit-procedures.test.ts,
        // where every failing fixture carries a stored figure that is wrong.
        //
        // These two rules REPLACE the base block's options for these files, and
        // its clipboard and date-input selectors cannot apply to server-side
        // procedure modules, which render nothing and run no browser API.
        files: ['src/app-layer/services/audit-procedures/**/*.ts'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            group: ['**/FindingRepository', '**/usecases/finding', '**/usecases/finding/**'],
                            message:
                                'An audit procedure writes no Finding: each exception is a propose_finding proposal a person decides.',
                        },
                    ],
                },
            ],
            'no-restricted-syntax': [
                'error',
                {
                    selector:
                        'MemberExpression[property.name=/^(resultJson|checkResult|actionsInWindow|anomalous|executedAt|controlTestRun)$/], Property[key.name=/^(resultJson|checkResult|actionsInWindow|anomalous|executedAt|controlTestRun)$/]',
                    message:
                        'An audit procedure re-performs from raw rows: it never reads a stored derived figure (a check result, an execution result, a card or breaker count, a control-test run, an executedAt stamp). See docs/agentic-audit-procedures.md, Re-performance.',
                },
                {
                    selector:
                        "CallExpression[callee.object.property.name='finding'][callee.property.name=/^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/]",
                    message: 'An audit procedure writes no Finding; it raises a propose_finding proposal.',
                },
                {
                    selector: "Literal[value=/^(propose_risks|propose_controls|draft_policy|propose_process_map)$/]",
                    message: 'The auditor proposes findings and nothing else.',
                },
            ],
        },
    },
    {
        // ── The agentic path only ──
        //
        // `no-raw-prompt-logging` is the digest-only rule the AI-feature path
        // already keeps by convention (`src/app-layer/ai/decision-log` digests
        // its input and says so in a comment). A comment binds one module; this
        // binds a path — the one where the content arrives from an unvetted
        // external principal and the sink is a plaintext, hash-chained,
        // never-deleted audit row.
        //
        // Scoped rather than repo-wide because the vocabulary it polices
        // (`payload`, `context`, `input`, `args`) is ordinary English
        // elsewhere. A rule that fires on correct code teaches people to
        // disable it, and a disabled rule protects the path it was written for
        // least of all.
        //
        // The globs come from ./eslint-rules/agentic-path.js, which the
        // companion guard imports too. `reportUnanalysable` / `reportSinks`
        // stay OFF here — they are census output, not findings; the guard
        // turns them on to count what this rule could and could not judge.
        files: AGENTIC_PATH_GLOBS,
        rules: {
            'local/no-raw-prompt-logging': 'error',
        },
    },
    {
        // A focus indicator in the SHARED UI reads `--accent-default` /
        // `--accent-emphasis` (or the ring tokens), never a `--brand-*`
        // token. Inflect aliases the accent to its brand, so this changes no
        // pixel here; it is what lets a host that vendors this UI focus in a
        // different colour than it fills with (playerz.bg: yellow focus on
        // purple fills). Scoped to the shared directories because that is
        // where a host's copy comes from: app code under src/app and the
        // domain components is Inflect's alone, and Inflect's accent IS its
        // brand. See eslint-rules/rules/no-brand-focus-indicator.js.
        //
        // And it is drawn SOLID: an opacity modifier on a focus ring makes
        // its contrast depend on whatever it lands on. The table and card
        // rings were the accent at /40 and measured 1.7:1 to 2.8:1 against
        // WCAG 1.4.11's 3:1. See eslint-rules/rules/no-translucent-focus-indicator.js.
        files: [
            'src/components/ui/**/*.{ts,tsx}',
            'src/components/layout/**/*.{ts,tsx}',
            'packages/ui/src/**/*.{ts,tsx}',
        ],
        ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
        rules: {
            'local/no-brand-focus-indicator': 'error',
            'local/no-translucent-focus-indicator': 'error',
        },
    },
    {
        // `require-agent-attribution` is an invariant about PRODUCTION write
        // sites, and its companion guard already says so — the guard's
        // population is `repoFiles({ under: 'src' })`. The ESLint config did
        // not agree, so the rule also ran over `tests/`, where the one fixture
        // that MUST create an unattributed row lives: the legacy-backfill suite
        // seeds pre-migration `AgentProposal` / `WorkflowRun` rows precisely to
        // prove the backfill adopts them. Attributing those would delete the
        // thing under test.
        //
        // Scoped here rather than inside the rule so the two populations are
        // stated in one idiom each and can be compared: guard = under 'src',
        // lint = off outside it.
        files: ['tests/**/*.ts', 'tests/**/*.tsx'],
        rules: {
            'local/require-agent-attribution': 'off',
            // Same reasoning again: a production invariant, and the suite that
            // proves it has to break it. The #4241 integration test's CONTROL is
            // an unqualified `workflowRun.findFirst` that must throw, and fixture
            // writes read back whole rows of runs this build wrote itself.
            'local/no-typed-run-driver-read': 'off',
            // Same reasoning, same shape. `require-mcp-tool-authorization`'s
            // companion guard is `tests/guards/mcp-tools-use-shared-authz.test.ts`,
            // whose population is `repoFiles({ under: 'src' })` — it runs the
            // rule itself over exactly the files under `src/` that mention
            // `inputSchema`. Leaving the lint side repo-wide would make the two
            // populations disagree, and the disagreement is where the trouble
            // lives: a test that needs to BUILD a descriptor with no
            // `authorize` — to prove the funnel refuses one — would be
            // unwritable, which is the same trap the sibling rule above fell
            // into with the legacy-backfill fixture.
            'local/require-mcp-tool-authorization': 'off',
        },
    },
    {
        // #3922 — jest's transform does not typecheck, so regex syntax newer
        // than the tsconfig target runs green locally and fails the Typecheck
        // job after the push. Scoped to the files tsc checks: `.ts` / `.tsx`
        // (tsc reports nothing for an allowJs `.js`), minus tsconfig's own
        // `exclude`. See eslint-rules/rules/regex-within-ts-target.js.
        files: ['**/*.ts', '**/*.tsx'],
        ignores: TSCONFIG.ignores,
        rules: {
            'local/regex-within-ts-target': ['error', { target: TSCONFIG.targetYear }],
        },
    },
    {
        // #4371 — a test client with no `transactionOptions` leaves every
        // interactive transaction on Prisma's 2000 ms default maxWait, which
        // CI shard load exceeds: a cleanup that threw it failed a whole suite
        // and ejected a queued PR (#4367). Every client under tests/ carries
        // TENANT_TX_OPTIONS; this keeps it that way. The production client
        // budgets each call instead, so the rule stays out of src/.
        files: ['tests/**/*.ts', 'tests/**/*.tsx'],
        rules: {
            'local/require-test-prisma-transaction-budget': 'error',
            // #4659 — a regex that strips comments by position takes a `/*` or
            // `//` inside a string for a comment and deletes the code after it
            // before a guard reads it. Copied into 110 test files before it was
            // migrated to codeOf; this keeps it from coming back by copy-paste.
            'local/no-positional-comment-strip': 'error',
        },
    },
    {
        // #4579 — a promise nobody awaits rejects into nothing: no error
        // reaches the caller, the job or the request, and nothing is logged.
        // The rule had never run anywhere. It first covered the server code
        // (0 hits in app-layer, 2 intentional ones in lib, each disabled in
        // place with its reason).
        //
        // #4585 extended it to all of `src/`, the UI included (owner decision,
        // 2026-10-30). The UI's ~165 hits were said to be handlers whose
        // callees handle their own errors; measured, that held for most and
        // not for all. Three pages could hang on a network failure and sixteen
        // loaders let the rejection escape. Those now handle it, and every
        // other UI call site marks its promise `void` because the callee owns
        // the failure. A new one has to make the same choice.
        //
        // The rule is TYPE-AWARE, so this block gives its files a TypeScript
        // program: `src/` and what it imports, without the tests, which cost
        // the lint its memory (tsconfig.lint.json). Do not try the rule with
        // `eslint --rule`: that cannot load type information, exits 2 with a
        // plugin error and reports nothing, which reads like a clean pass.
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        languageOptions: {
            parserOptions: {
                project: './tsconfig.lint.json',
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            '@typescript-eslint/no-floating-promises': 'error',
        },
    },
    {
        // THE AGENT-FLOW CANVAS IS TLDRAW, NEVER XYFLOW (D-L2-3, 2026-10-29;
        // docs/ai-architecture/langflow.md). The process canvas is retiring
        // xyflow (#2962), and a feature built on it would be built twice and
        // would block that removal. Error level, over every agent-flow file:
        // the projection, its graph, its shapes and its route.
        //
        // This REPLACES the base block's `no-restricted-imports` for these
        // files, so the table-barrel pattern is repeated here rather than lost.
        files: [
            'src/lib/agentic/agent-canvas-projection.ts',
            'src/app-layer/usecases/agent-canvas-projection.ts',
            'src/lib/processes/agent-view/**/*.{ts,tsx}',
            'src/components/processes/agent-view/**/*.{ts,tsx}',
            'src/lib/processes/agent-flow/**/*.{ts,tsx}',
            'src/components/processes/agent-flow/**/*.{ts,tsx}',
            'src/app/t/**/processes/agents/**/*.{ts,tsx}',
        ],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            group: ['@xyflow/*', 'reactflow', 'reactflow/*'],
                            message:
                                'The agent-flow canvas is drawn by tldraw only (D-L2-3); xyflow is being retired (#2962).',
                        },
                        {
                            group: ['@/components/ui/table/*'],
                            message: "Import from '@/components/ui/table' (barrel) instead of deep sub-modules.",
                        },
                    ],
                },
            ],
        },
    },
];

export default config;
