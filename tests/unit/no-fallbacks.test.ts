import fs from 'fs';
import path from 'path';

function walkDir(dir: string, fileList: string[] = []) {
    const files = fs.readdirSync(dir);

    for (const file of files) {
        const filePath = path.join(dir, file);
        if (fs.statSync(filePath).isDirectory()) {
            if (file !== 'node_modules' && file !== '.next') {
                walkDir(filePath, fileList);
            }
        } else if (file.endsWith('.ts') || file.endsWith('.tsx')) {
            fileList.push(filePath);
        }
    }

    return fileList;
}

describe('Static Analysis: No process.env fallbacks', () => {
    it('should not contain forbidden process.env or secret fallback patterns in src', () => {
        const repoRoot = path.resolve(__dirname, '../..');
        const srcDir = path.resolve(repoRoot, 'src');
        const files = walkDir(srcDir);

        /*
            THE ENV DEFINITION MODULES — the only files allowed to map
            `process.env`, because mapping it is what they are for. There are
            TWO since #4764 split the client variables out of `src/env.ts`.

            Listed by exact repo-relative path, replacing an
            `endsWith('env.ts')` suffix test. The suffix was the bug waiting to
            happen: ANY new file whose name ends in those seven characters —
            `client-env.ts`, `legacy-env.ts` — would have inherited a raw
            `process.env` exemption from its filename alone, with nothing
            recording the decision. A path list cannot be joined by accident.
        */
        const ENV_DEFINITION_MODULES = ['src/env.ts', 'src/env-client.ts'];

        let foundErrors = false;

        for (const file of files) {
            // Ignore the env definitions themselves since they map process.env
            if (ENV_DEFINITION_MODULES.includes(path.relative(repoRoot, file))) continue;
            // Infrastructure routes intentionally use process.env for env gating / build info
            if (file.includes('health') && file.includes('route.ts')) continue;
            if (file.includes('readyz') && file.includes('route.ts')) continue;
            if (file.includes('livez') && file.includes('route.ts')) continue;
            if (file.includes('staging') && file.includes('route.ts')) continue;
            // Stripe SDK wrapper intentionally uses process.env for lazy key loading
            if (file.endsWith('stripe.ts')) continue;
            // Observability modules bootstrap before env validation (OTel/Sentry/diagnostics)
            if (file.includes('observability')) continue;
            if (file.endsWith('instrumentation.ts')) continue;
            // Diagnostics endpoint reads runtime-only observability config (OTEL_*, SENTRY_*, LOG_LEVEL)
            if (file.includes('diagnostics') && file.includes('route.ts')) continue;
            // Encryption module reads DATA_ENCRYPTION_KEY directly (must work before env validation)
            if (file.endsWith('encryption.ts') && file.includes('security')) continue;
            // Redis connection helper reads REDIS_URL directly (graceful null when unconfigured, pre-env-validation)
            if (file.endsWith('redis.ts') && file.includes('lib')) continue;
            // Mailer bootstraps the SMTP transport from process.env directly:
            // reading the validated @/env module left the mailer on the console
            // sink in the turbopack prod bundle (a route-handler chunk surfaced
            // no SMTP_* vars), silently dropping every invite/verification email.
            // process.env is populated identically in every chunk. Same
            // env.ts-snapshot-doesn't-reach-this-chunk rationale as the
            // rate-limit / docs / health carve-outs above.
            if (file.endsWith('mailer.ts') && file.includes('lib')) continue;
            // The deployment's sender address, which `mailer.ts` (transport
            // default) and `notifications/settings.ts` (per-tenant fallback)
            // both need. It carries the SAME carve-out reason as mailer.ts
            // directly above — a bundled route chunk can surface no SMTP_* on
            // the `@/env` copy, so `env.SMTP_FROM` reads undefined and the
            // caller silently falls back. That is not hypothetical here: both
            // files previously hardcoded `noreply@inflect.app`, production's
            // relay had verified a different domain, and 520 messages were
            // rejected `550 ... not verified` between 2026-06-03 and
            // 2026-09-03 with nothing surfacing it. This module exists so
            // there is one address to set rather than two to keep in sync.
            if (file.endsWith('sender-identity.ts')) continue;
            // Where somebody who is stuck is sent. The emails that carry it are
            // built in the same bundled chunks as the sender address above, so it
            // is read as that is, in this one module. `env.ts` checks its form.
            if (path.relative(repoRoot, file) === 'src/lib/support/support-email.ts') continue;
            // Edge middleware reads CSP_REPORT_ONLY before env validation (optional runtime toggle)
            if (file.endsWith('middleware.ts') && !file.includes('pii-middleware')) continue;
            // Dub-ported utility files use process.env by upstream design
            if (file.includes('dub-utils')) continue;
            // ui-config endpoint is intentionally a runtime process.env
            // reader so operators can toggle AUTH_CREDENTIALS_UI_HIDDEN
            // without a rebuild/rollout (NEXT_PUBLIC_* inlines at build
            // time). See the docblock in the file.
            if (file.endsWith('ui-config/route.ts')) continue;
            // Rate-limit bypass predicate reads RATE_LIMIT_ENABLED /
            // NODE_ENV at request time so tests can flip the bypass
            // per-test via env mutation (used by the Epic A.2/A.3
            // suites and the Epic B end-to-end). Reading through the
            // cached env.ts snapshot would freeze the value at import
            // time and break those flows.
            if (file.endsWith('rate-limit-key.ts')) continue;
            // GAP-17 read-tier rate limiter follows the same convention
            // as rate-limit-key.ts above — NEXT_TEST_MODE must be
            // read at request time so the Playwright suite can flip the
            // bypass per-test without re-importing the module.
            if (file.endsWith('apiReadRateLimit.ts')) continue;
            // The anthropic-workspace provider's end-to-end seam (#4164) reads
            // NEXT_TEST_MODE at call time, as the two rate limiters above do:
            // it is not in the env schema, and the seam must answer per
            // process. Only this one file; the provider itself reads no env raw.
            if (file.endsWith('providers/anthropic-workspace/e2e-faux.ts')) continue;
            // GAP-10 Swagger-UI route gates prod via process.env.NODE_ENV
            // (HARD 404 in production). Same rationale as health/readyz
            // routes above — env.ts snapshot freezes at import time and
            // the route MUST refuse to render under prod.
            if (file.endsWith('docs/route.ts')) continue;
            // GAP-18 billing entitlements reads STRIPE_SECRET_KEY at
            // module load to decide SaaS vs self-hosted mode. The
            // decision MUST happen before env.ts validation runs
            // because self-hosted deployments deliberately do not
            // configure STRIPE_SECRET_KEY (the variable is treated as
            // optional under that mode). Routing through env.ts
            // would force every self-hosted operator to set the
            // variable to satisfy schema validation, contradicting
            // the operating model documented in docs/billing.md.
            if (file.endsWith('billing/entitlements.ts')) continue;
            // The STRIPE_SECRET_KEY read MOVED here from entitlements.ts above
            // (#3328) so the SSRF egress guard can ask which deployment this is
            // without pulling Prisma into `node:dns`-only code. Same read, same
            // GAP-18 rationale, one file along — not a new exemption.
            if (file.endsWith('billing/billing-mode.ts')) continue;
            // The Stripe prices of the module offers and the portal's settings. The
            // same read as the workspace plans' prices in `stripe.ts` above, kept
            // apart from the SDK and Prisma because `module-subscriptions.ts` only
            // asks whether an offer is sold by card. `env.ts` names all five.
            if (path.relative(repoRoot, file) === 'src/lib/billing/module-prices.ts') continue;
            // The self-hosted private-address CIDR allowlist (#3328). Read raw
            // rather than through env.ts for two reasons: env.ts VALIDATES this
            // same variable's shape at startup, so what is read here has already
            // been checked and a bad value fails the boot rather than reaching
            // this parser; and the module is imported by `webhook-safety.ts`,
            // which deliberately carries `node:dns` and `undici` and nothing
            // else. Every failure mode of the read — unset, unparseable, wrong
            // deployment mode — resolves to "refuse", so it cannot widen egress.
            if (file.endsWith('security/egress-allowlist.ts')) continue;
            // ClientProviders gates the Driver.js onboarding-tour
            // auto-trigger via NEXT_PUBLIC_TEST_MODE. NEXT_PUBLIC_*
            // env vars MUST be read via `process.env.NEXT_PUBLIC_*`
            // for Next.js's build-time inlining to fire — env.ts
            // validates at runtime and would break the inlining.
            // The fallback to `process.env.NODE_ENV` covers test
            // environments that don't set NEXT_PUBLIC_TEST_MODE
            // explicitly (e.g. jsdom + jest).
            if (file.endsWith('layout/ClientProviders.tsx')) continue;
            // use-calendar-badge gates the sidebar polling fetch via
            // NEXT_PUBLIC_TEST_MODE for the same build-time-inlining
            // reason. Two SidebarContent mounts × N test page loads
            // produced enough in-flight requests to keep
            // `waitForLoadState('networkidle')` from settling on slow
            // CI runners — see the docblock in use-calendar-badge.ts.
            if (file.endsWith('use-calendar-badge.ts')) continue;
            // Epic 69 SWRDevTools is dev-only by design — it gates
            // visibility on `process.env.NODE_ENV === 'development'`
            // AND `process.env.NEXT_PUBLIC_TEST_MODE === '1'` so
            // Next.js can tree-shake the entire panel from the prod
            // bundle. NEXT_PUBLIC_* MUST be read via process.env for
            // the build-time inlining to fire; routing through env.ts
            // would break the inlining (same rationale as
            // ClientProviders + use-calendar-badge above).
            if (file.endsWith('dev/swr-devtools.tsx')) continue;
            // use-keyboard-shortcut refuses a WCAG 2.1.4 violation -- a single
            // printable character bound globally -- by throwing, and it must
            // throw in development and test while doing NOTHING in production.
            // An accessibility defect should stop a developer, not a user
            // mid-session, so the check cannot be unconditional.
            //
            // It reads `process.env.NODE_ENV` for the same reason
            // `dev/swr-devtools.tsx` above does: this is a CLIENT module, and
            // env.ts carries NODE_ENV in its SERVER schema, which t3-env
            // refuses to hand to client code. `process.env.NODE_ENV` is also
            // what Next.js inlines at build time, so the throw and its message
            // are tree-shaken out of the production bundle entirely rather than
            // shipped behind a runtime branch.
            //
            // No configuration is being read here -- it is a build-mode
            // constant, which is the distinction this guard exists to police.
            if (file.endsWith('hooks/use-keyboard-shortcut.tsx')) continue;
            // The posture collectors' child-environment ALLOWLIST (#5253). This
            // file exists to STOP environment values propagating: all three
            // posture providers used to build their CLI child as
            // `{ ...process.env }`, which handed a third-party binary the master
            // KEK and the database password, and let an ambient cloud credential
            // authenticate a scan whose connection supplied none — so the
            // benchmark ran against the PLATFORM's account and was filed as the
            // tenant's evidence.
            //
            // It reads the ambient environment by KEY, through
            // `process.env[key]` over a reviewed allowlist, which this guard's
            // dotted pattern does not match and should not: those keys are
            // `PATH`, `HOME`, `TMPDIR` and locale — the OS environment a child
            // process needs to run at all, not application configuration, and
            // not things `env.ts` could validate or should carry.
            //
            // The ONE dotted read is `process.env.NODE_ENV`, and it reads no
            // configuration either: `NodeJS.ProcessEnv` — the type
            // `execFile`'s `env` option takes — declares NODE_ENV required and
            // readonly (`next/types/global.d.ts`), so an object without it does
            // not typecheck. Same distinction `use-keyboard-shortcut.tsx` above
            // draws: a build-mode constant, not configuration, which is what
            // this guard exists to police.
            if (file.endsWith('integrations/collector-child-env.ts')) continue;
            // The sign-in host swap (Infleqt Audit 5a). NextAuth v4 reads
            // `process.env.NEXTAUTH_URL` itself, in the synchronous prefix of
            // its handler, to build every callback and redirect, and takes no
            // origin as an argument. So the one way to end a sign-in on the
            // host it started on is to set the variable around that call and
            // restore it in `finally`. It is a WRITE of NextAuth's input, not a
            // configuration read: the configured value comes from `env.ts`.
            if (file.endsWith('lib/auth/next-auth-host-route.ts')) continue;

            const content = fs.readFileSync(file, 'utf8');

            // Look for `process.env.Something`
            if (content.includes('process.env.')) {
                console.error(`Forbidden 'process.env' usage found in ${file}`);
                foundErrors = true;
            }

            // Look for `|| "secret"` or `|| 'secret'` pattern (simplistic regex but effective)
            if (/\|\|\s*["'].*secret.*["']/i.test(content)) {
                console.error(`Forbidden hardcoded secret fallback found in ${file}`);
                foundErrors = true;
            }
        }

        expect(foundErrors).toBe(false);
    });
});
