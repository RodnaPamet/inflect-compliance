/**
 * DAST (OWASP ZAP) gating invariants — nightly baseline + weekly full scan.
 *
 * WHY THIS FILE WAS REWRITTEN (2026-08-29). The previous version asserted
 * the scan was non-blocking and called the next block a "sunset check":
 *
 *     const sunset = lines.some(
 *         (l) => /^\s*#/.test(l) && /\d{4}-\d{2}-\d{2}/.test(l) && /fail_action:\s*true/.test(l),
 *     );
 *
 * That greps for the SHAPE of a comment. It never parsed the date and never
 * compared it to anything, so it was structurally incapable of failing: the
 * declared 2026-07-24 sunset passed and the guard stayed green for 36 days
 * while reading, in CI, as coverage of exactly that deadline. A check that
 * cannot fire is worse than no check.
 *
 * The invariant now enforced instead:
 *
 *   1. A DAST scan step is BLOCKING (`fail_action: true`, no
 *      `continue-on-error`) unless it declares a dated deferral.
 *   2. A deferral is a machine-readable `DAST-NON-BLOCKING-UNTIL: YYYY-MM-DD`
 *      marker, and this guard compares it TO THE REAL CLOCK — it fails the
 *      day after the date passes. A deferral cannot outlive its deadline.
 *   3. A deferral never covers High/Critical. Every scan runs
 *      `.zap/assert-no-high-risk.mjs`, which fails on a HIGH even when a
 *      `.zap/rules.tsv` IGNORE line covers the rule.
 *
 * The date arithmetic is exercised against fixed clocks below, so this file
 * proves the comparison is live rather than asserting the current markers
 * happen to be in the future (an all-green population would otherwise look
 * identical to a check that never ran).
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const ROOT = path.resolve(__dirname, '../..');
const DAST_YML = '.github/workflows/dast.yml';
const DAST_FULL_YML = '.github/workflows/dast-full.yml';
const RULES_TSV = '.zap/rules.tsv';
const HIGH_GATE = '.zap/assert-no-high-risk.mjs';

/** Every workflow in the DAST family; both obey the same gating rules. */
const DAST_WORKFLOWS = [DAST_YML, DAST_FULL_YML];

/**
 * The deferral marker. A REAL date is required — the prose placeholder
 * `DAST-NON-BLOCKING-UNTIL: <YYYY-MM-DD>` in dast.yml's header, which
 * documents the mechanism rather than invoking it, deliberately does not
 * match.
 */
const DEFERRAL_RE = /DAST-NON-BLOCKING-UNTIL:\s*(\d{4}-\d{2}-\d{2})/g;

/**
 * A deferral longer than this is a way of never deciding. Six months is
 * already generous for "we are tuning an allowlist".
 */
const MAX_DEFERRAL_DAYS = 180;

interface WorkflowStep {
    name?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    if?: string;
    'continue-on-error'?: boolean | string;
    with?: Record<string, unknown>;
}
interface WorkflowJob {
    steps?: WorkflowStep[];
    strategy?: { matrix?: { user?: Record<string, string>[] } };
}
interface Workflow {
    jobs?: Record<string, WorkflowJob>;
}

const abs = (rel: string) => path.join(ROOT, rel);
const read = (rel: string) => fs.readFileSync(abs(rel), 'utf-8');
const loadWorkflow = (rel: string) => yaml.load(read(rel)) as Workflow;

/** Every step in the file that runs a ZAP scan action (baseline or full). */
function zapScanSteps(wf: Workflow): WorkflowStep[] {
    return Object.values(wf.jobs ?? {})
        .flatMap((job) => job.steps ?? [])
        .filter((step) => typeof step.uses === 'string' && step.uses.startsWith('zaproxy/action-'));
}

/**
 * A scan step is blocking when a finding can actually turn the job red.
 * BOTH switches matter: `continue-on-error` overrides the action's own
 * verdict, and action-baseline/full only call `core.setFailed` on a
 * findings exit code when `fail_action` is true.
 */
function isBlocking(step: WorkflowStep): boolean {
    const continueOnError = String(step['continue-on-error'] ?? 'false').toLowerCase() === 'true';
    const failAction = String(step.with?.fail_action ?? 'false').toLowerCase() === 'true';
    return failAction && !continueOnError;
}

/** Dated deferral markers declared in a workflow file, in file order. */
function deferralDates(rel: string): string[] {
    return [...read(rel).matchAll(DEFERRAL_RE)].map((m) => m[1]);
}

type DeferralVerdict = 'active' | 'expired' | 'unreasonable';

/**
 * The live half of this guard. `now` is injected so the arithmetic can be
 * pinned by tests; the real assertions pass `new Date()`.
 *
 * The deadline day itself is still active (end-of-day UTC), so a marker
 * dated today does not fail until tomorrow.
 */
function deferralVerdict(dateStr: string, now: Date): DeferralVerdict {
    const deadline = Date.parse(`${dateStr}T23:59:59Z`);
    if (Number.isNaN(deadline)) return 'expired'; // an unparseable date is not a deferral
    if (now.getTime() > deadline) return 'expired';
    const maxAhead = now.getTime() + MAX_DEFERRAL_DAYS * 24 * 60 * 60 * 1000;
    if (deadline > maxAhead) return 'unreasonable';
    return 'active';
}

describe('DAST deferral clock', () => {
    // These fix the mechanism itself. Without them, a population whose
    // markers all sit in the future is indistinguishable from a comparison
    // that never happens — which is precisely how the old check failed.
    const now = new Date('2026-08-29T08:00:00Z');

    it('a marker whose date has passed is EXPIRED', () => {
        expect(deferralVerdict('2026-07-24', now)).toBe('expired');
        expect(deferralVerdict('2026-08-28', now)).toBe('expired');
    });

    it('the deadline day itself is still active, the next day is not', () => {
        expect(deferralVerdict('2026-08-29', now)).toBe('active');
        expect(deferralVerdict('2026-08-29', new Date('2026-08-30T00:00:01Z'))).toBe('expired');
    });

    it('a date beyond the maximum window is UNREASONABLE, not a deferral', () => {
        expect(deferralVerdict('2026-10-11', now)).toBe('active');
        expect(deferralVerdict('2099-01-01', now)).toBe('unreasonable');
    });

    it('an unparseable date is treated as expired, never as an open deferral', () => {
        expect(deferralVerdict('not-a-date', now)).toBe('expired');
    });
});

describe('DAST workflow gating', () => {
    it.each(DAST_WORKFLOWS)('%s exists and declares a ZAP scan step', (rel) => {
        expect(fs.existsSync(abs(rel))).toBe(true);
        expect(zapScanSteps(loadWorkflow(rel)).length).toBeGreaterThan(0);
    });

    it.each(DAST_WORKFLOWS)(
        '%s: every non-blocking scan carries an UNEXPIRED dated deferral',
        (rel) => {
            const steps = zapScanSteps(loadWorkflow(rel));
            const nonBlocking = steps.filter((s) => !isBlocking(s));
            const dates = deferralDates(rel);

            if (nonBlocking.length === 0) {
                // A blocking scan must not leave a stale deferral behind —
                // it would read as an open decision that is already made.
                expect({ file: rel, staleDeferrals: dates }).toEqual({
                    file: rel,
                    staleDeferrals: [],
                });
                return;
            }

            expect({
                file: rel,
                nonBlockingSteps: nonBlocking.map((s) => s.name ?? s.uses),
                markers: dates,
            }).toEqual({
                file: rel,
                nonBlockingSteps: nonBlocking.map((s) => s.name ?? s.uses),
                markers: [expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)],
            });

            const verdict = deferralVerdict(dates[0], new Date());
            expect({
                file: rel,
                deferredUntil: dates[0],
                verdict,
                fix:
                    `${rel} runs its ZAP scan non-blocking under a deferral that is no longer ` +
                    `valid. Either drop continue-on-error + set fail_action: true (the nightly ` +
                    `baseline did this on 2026-08-29), or move DAST-NON-BLOCKING-UNTIL with a ` +
                    `written reason. See docs/dast.md.`,
            }).toMatchObject({ verdict: 'active' });
        },
    );

    it('the nightly baseline is BLOCKING (its tuning window closed 2026-07-24)', () => {
        const steps = zapScanSteps(loadWorkflow(DAST_YML));
        expect(steps.map((s) => ({ name: s.name, blocking: isBlocking(s) }))).toEqual(
            steps.map((s) => ({ name: s.name, blocking: true })),
        );
        expect(deferralDates(DAST_YML)).toEqual([]);
    });

    it.each(DAST_WORKFLOWS)('%s: a deferral never covers HIGH+ — the gate always runs', (rel) => {
        const wf = loadWorkflow(rel);
        const gateSteps = Object.values(wf.jobs ?? {})
            .flatMap((job) => job.steps ?? [])
            .filter((s) => typeof s.run === 'string' && s.run.includes(HIGH_GATE));
        expect({ file: rel, gateSteps: gateSteps.length }).toEqual({ file: rel, gateSteps: 1 });
        // It must run even when the scan step already failed, else a scan
        // that exits non-zero would skip the HIGH+ verdict entirely.
        expect(gateSteps[0]).toMatchObject({ if: 'always()' });
    });

    it('the HIGH+ gate script exists', () => {
        expect(fs.existsSync(abs(HIGH_GATE))).toBe(true);
    });
});

describe('DAST workflow scope', () => {
    const nightly = read(DAST_YML);
    const weekly = read(DAST_FULL_YML);

    it('the baseline runs nightly and the full scan weekly', () => {
        expect(nightly).toMatch(/-\s*cron:\s*'0 4 \* \* \*'/);
        expect(weekly).toMatch(/-\s*cron:\s*'0 5 \* \* 0'/);
    });

    it('the full scan uses the ACTIVE action, the baseline the passive one', () => {
        expect(weekly).toMatch(/zaproxy\/action-full-scan@/);
        expect(weekly).not.toMatch(/zaproxy\/action-baseline@/);
        expect(nightly).toMatch(/zaproxy\/action-baseline@/);
    });

    it.each(DAST_WORKFLOWS)('%s authenticates via the real NextAuth credentials flow', (rel) => {
        // action-baseline/full only support header-injection auth; without
        // the session cookie the scan never reaches a gated route.
        const yml = read(rel);
        expect(yml).toMatch(/\/api\/auth\/callback\/credentials/);
        expect(yml).toMatch(/ZAP_AUTH_HEADER=Cookie/);
        expect(yml).toMatch(/ZAP_AUTH_HEADER_VALUE=next-auth\.session-token=/);
    });

    it.each(DAST_WORKFLOWS)('%s: the scanner is given the host name alone, and asked whether it signs in before it scans', (rel) => {
        // ZAP adds the header where the request's HOST NAME contains the site. With
        // `localhost:3006` it signed no request in, and every scan of every role
        // stopped at the sign-in page and was green, until 27 December 2026. The
        // step in between asks the scanner itself (tests/unit/zap-scanner-signs-in.test.ts).
        const steps = Object.values(loadWorkflow(rel).jobs ?? {}).flatMap((job) => job.steps ?? []);
        const at = (found: (s: (typeof steps)[number]) => boolean) => steps.findIndex(found);
        const login = at((s) => (s.name ?? '').startsWith('Log in as'));
        const asks = at((s) => (s.run ?? '') === 'node .zap/assert-scanner-signs-in.mjs http://localhost:3006/');
        const scan = at((s) => (s.uses ?? '').startsWith('zaproxy/action-'));
        expect([login, asks, scan]).toEqual([login, login + 1, login + 2]);
        const site = /echo "ZAP_AUTH_HEADER_SITE=([^"]*)"/.exec(steps[login]?.run ?? '')?.[1];
        const target = String(steps[scan]?.with?.target ?? '').replace('${{ matrix.user.home }}', '');
        expect({ site, host: new URL(target).hostname }).toEqual({ site: 'localhost', host: 'localhost' });
    });

    it('the baseline scans the full role matrix (owner/editor/reader/auditor/client)', () => {
        for (const role of ['owner', 'editor', 'reader', 'auditor', 'client']) {
            expect(nightly).toMatch(new RegExp(`role:\\s*${role}\\b`));
        }
    });

    it('the Client passes its MFA challenge before it scans (Infleqt Audit 2H)', () => {
        // A Client always owes an MFA code (2d). Its matrix entry names the
        // workspace whose challenge it passes, the login step runs the pass,
        // and the step fails unless the namespace home then answers 200 —
        // without that, a Client scan would cover only the MFA pages and
        // still go green. It starts at that home, whose first HTML links the
        // seeded request (tests/integration/client-seeded-request.test.ts). Read through a constant path, so every needle
        // below is checked for being the only place it matches.
        const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/dast.yml'), 'utf8');
        expect(workflow).toMatch(/role: client, email: 'client@acme\.com', mfaSlug: 'acme-client', home: '\/t\/acme-client\/client' \}/);
        expect(workflow).toMatch(/MFA_SLUG: \$\{\{ matrix\.user\.mfaSlug \}\}/);
        expect(workflow).toMatch(/node \.zap\/pass-mfa\.mjs http:\/\/localhost:3006 "\$MFA_SLUG" "\$SESSION"/);
        expect(workflow).toMatch(/if \[ "\$home" != "200" \]/);
        expect(fs.existsSync(path.join(ROOT, '.zap/pass-mfa.mjs'))).toBe(true);
    });

    it('the PM scans start inside the module, and stop when it does not let them in (Islestone module HM)', () => {
        // `home` is the matrix entry's start page. It is ZAP's target, so the
        // crawl is seeded inside the module, and the login step fails unless it
        // answers 200: a workspace that lost the module answers a redirect, and
        // a scan of what it leads to would go green. That the seeded workspace
        // does hold the module is tests/integration/pm-seeded-workspace.test.ts.
        const scans = (job: { steps?: { uses?: string }[] }) => (job.steps ?? []).some((s) => (s.uses ?? '').startsWith('zaproxy/action-'));
        const jobs = DAST_WORKFLOWS.map((rel) => Object.values(loadWorkflow(rel).jobs ?? {}).find(scans));
        const shape = jobs.map((job) => {
            const login = (job?.steps ?? []).find((s) => (s.name ?? '').startsWith('Log in as'));
            const scan = (job?.steps ?? []).find((s) => (s.uses ?? '').startsWith('zaproxy/action-'));
            return {
                asked: login?.env?.SCAN_HOME,
                refuses: (login?.run ?? '').includes('if [ "$start" != "200" ]; then') && (login?.run ?? '').includes('"http://localhost:3006$SCAN_HOME"'),
                follows: /curl [^\n]*-L/.test(login?.run ?? ''),
                target: scan?.with?.target,
            };
        });
        const expected = { asked: '${{ matrix.user.home }}', refuses: true, follows: false, target: 'http://localhost:3006${{ matrix.user.home }}' };
        expect(shape).toEqual([expected, expected]);
    });

    it('the title of every issue the scans open can be searched for', () => {
        // The action looks for its open issue with GitHub's issue search, before it
        // looks at what the scan found. A word straight after a closing bracket is
        // refused there (422), which made the PM module's weekly job red over a scan
        // without findings.
        const titles = DAST_WORKFLOWS.flatMap((rel) =>
            Object.values(loadWorkflow(rel).jobs ?? {}).flatMap((job) => {
                const users = job.strategy?.matrix?.user ?? [];
                const scan = (job.steps ?? []).find((s) => (s.uses ?? '').startsWith('zaproxy/action-'));
                return users.map((user) => String(scan?.with?.issue_title ?? '').replace(/\$\{\{ matrix\.user\.(\w+) \}\}/g, (_, key: string) => user[key] ?? ''));
            }),
        );
        expect(titles).toHaveLength(12);
        expect(titles.filter((title) => title === '' || /\)\S/.test(title))).toEqual([]);
        expect(new Set(titles).size).toBe(titles.length);
    });

    it('the full scan publishes to its own SARIF category + shares the allowlist', () => {
        expect(weekly).toMatch(/category:\s*zap-full/);
        expect(weekly).toMatch(/rules_file_name:\s*'\.zap\/rules\.tsv'/);
    });

    it('the full scan leaves the scripts of the build out of its attack, and the jobs of one account attack the rest between them, each page once', () => {
        // ZAP only warns when the hook is not there, and then attacks everything in every job.
        const hook = '.zap/active-scan-scope.py';
        const job = Object.values(loadWorkflow(DAST_FULL_YML).jobs ?? {})[0];
        const steps = job?.steps ?? [];
        const scan = steps.findIndex((s) => (s.uses ?? '').startsWith('zaproxy/action-'));
        expect(steps[scan]?.with?.cmd_options).toContain(`--hook=/zap/wrk/${hook} `);
        // The scanner presses "Print" too, and its browser waited for the window it opens.
        for (const [key, value] of [['name', 'print.enabled'], ['value', 'false'], ['enabled', 'true']]) expect(steps[scan]?.with?.cmd_options).toContain(` -config selenium.firefoxPrefs.pref(0).${key}=${value}`);
        const told = steps.findIndex((s) => s.run === "echo '${{ matrix.user.attacks }}' > .zap/attacks");
        expect({ told: told >= 0, before: told < scan }).toEqual({ told: true, before: true });

        const users = job?.strategy?.matrix?.user ?? [];
        // As ZAP's `load_custom_hooks` does it: the module knows no `__file__`.
        const load = `import json, sys, types, importlib.machinery as i; m = types.ModuleType('hook'); i.SourceFileLoader('hook', sys.argv[1]).exec_module(m); print(json.dumps([m.left_out(x) for x in sys.argv[2:]]))`;
        const leftOut = JSON.parse(execFileSync('python3', ['-B', '-c', load, abs(hook), ...users.map((user) => String(user.attacks))], { encoding: 'utf8' })) as string[][];
        const app = 'http://localhost:3006';
        const attackers = (url: string) => {
            const jobs = users.filter((_, i) => !leftOut[i].some((addresses) => new RegExp(addresses).test(url)));
            return Object.fromEntries([...new Set(users.map((user) => user.email))].map((email) => [email, jobs.filter((user) => user.email === email).length]));
        };
        const pages = [
            `${app}/`,
            `${app}/t/acme-corp/dashboard`,
            `${app}/t/acme-corp/admin`,
            `${app}/t/acme-corp/admin/members?status=ACTIVE`,
            `${app}/t/acme-corp/administrators`,
            `${app}/t/acme-corp/risks`,
            `${app}/t/acme-corp/risks?q=/_next/static/chunks/a.js`,
            `${app}/t/acme-corp/policies/cmy6mheuj09ctlf7d6y6qe22w`,
            `${app}/t/acme-corp/reports`,
            `${app}/t/acme-corp/reports/soa`,
            `${app}/t/acme-corp/reports/soa?framework=ISO27001`,
            `${app}/t/acme-corp/reports/soa/print?framework=ISO27001`,
            `${app}/api/t/acme-corp/risks`,
            `${app}/_next/static/chunks`,
            `${app}/_next/static/css/app.css`,
        ];
        const once = { 'admin@acme.com': 1, 'pm-owner@acme.com': 1 };
        expect(pages.map((url) => [url, attackers(url)])).toEqual(pages.map((url) => [url, once]));
        expect(attackers(`${app}/_next/static/chunks/app/layout-1a2b.js`)).toEqual({ 'admin@acme.com': 0, 'pm-owner@acme.com': 0 });
    });
});

describe('.zap/rules.tsv allowlist', () => {
    it('every entry is the ZAP-required 3 columns with a written reason', () => {
        expect(fs.existsSync(abs(RULES_TSV))).toBe(true);
        const dataLines = read(RULES_TSV)
            .split('\n')
            .filter((l) => /^\d+\t/.test(l));

        // At least the three seeded Next.js false-positives.
        expect(dataLines.length).toBeGreaterThanOrEqual(3);

        // ZAP rejects the rules file unless every entry has >= 3
        // tab-separated tokens (id, action, reason). The 3rd column IS the
        // mandatory written reason. (A 2-column file silently breaks every
        // scan.)
        for (const line of dataLines) {
            const cols = line.split('\t');
            expect(cols.length).toBeGreaterThanOrEqual(3);
            expect(['WARN', 'IGNORE', 'FAIL']).toContain(cols[1]);
            expect(cols[2].trim().length).toBeGreaterThan(0);
        }
    });
});
