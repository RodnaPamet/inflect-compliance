/**
 * GAP-20 — Accessibility (axe-core) E2E.
 *
 * Scans the highest-traffic product surfaces with axe-core and
 * fails the test on `serious` or `critical` WCAG violations. Lower-
 * severity findings are reported (visible in the test annotation
 * + console) but do not gate CI today — the codebase is not yet
 * at zero-violations baseline, and we want a hard gate on the
 * highest-impact issues without flooring the suite on `moderate`
 * findings until they're triaged.
 *
 * SURFACES COVERED
 *
 * Unauthenticated:
 *   • /login                 — primary auth surface, every visitor
 *   • /no-tenant             — error/transition page (post-login,
 *                                pre-tenant-context)
 *
 * Authenticated (admin@acme.com → acme-corp):
 *   • /t/{slug}/dashboard    — landing page, dense KPI grid
 *   • /t/{slug}/controls     — list page (DataTable + filter shell)
 *   • /t/{slug}/risks        — list page (filter + heatmap)
 *   • /t/{slug}/tasks        — list page (work items)
 *   • /t/{slug}/coverage     — dashboard-style page
 *
 * Authenticated, in a workspace the test makes:
 *   • /t/{slug}/evidence     — list page + uploads, with a row in the list
 *
 * Modal / interactive surfaces:
 *   • Create-control modal opened from /controls
 *
 * The PM module (pm-owner@acme.com → acme-projects, Islestone module HN):
 *   • My Work, a project's list, board and timeline, a page, a dashboard,
 *     over the records the seed makes (prisma/pm-workspace-seed.ts)
 *
 * AXE CONFIG
 *
 *   • Tags: `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`. WCAG 2.2
 *     rules tagged `wcag22aa` are ALSO enabled — they're a strict
 *     superset and any violation there is genuinely worth fixing.
 *
 *   • Disabled rules:
 *       — `region`: dashboards intentionally use sectioned cards
 *         without an outer <main> wrapper inside route segments
 *         (the AppShell layout owns the landmark structure). The
 *         rule fires on every section without an explicit role,
 *         which is noise here. Re-enable when AppShell exposes a
 *         single landmark per route.
 *
 *   • Severity gate: serious + critical violations FAIL the test.
 *     Minor and moderate are LOGGED for visibility but tolerated
 *     until baselined. The intention is to add them to the gate
 *     incrementally once each rule has been triaged across the
 *     surface.
 *
 * ADDING A NEW SURFACE
 *
 *   1. Add a new `test('...', ...)` block.
 *   2. Navigate to the page.
 *   3. Wait on a stable selector that's only present after the
 *      page has actually rendered (avoid `networkidle` — the test
 *      DB seed produces enough background activity to never fully
 *      idle).
 *   4. Call `runA11yScan(page, label)` — the helper handles the
 *      exclusion list, the assertion, and the actionable report.
 */
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signIn } from './audit-firm-session';
import { createIsolatedTenant, loginAndGetTenant, reloadUntilVisible, safeGoto, signInAs } from './e2e-utils';
import { ACCOUNT_BUTTON, PM_OWNER, PM_SEED_WORKSPACE, pmApi } from './pm-workspace';

// ─── Helpers ─────────────────────────────────────────────────────

interface AxeViolationNode {
    target: string[];
    failureSummary?: string;
    html?: string;
}
interface AxeViolation {
    id: string;
    impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
    description: string;
    help: string;
    helpUrl: string;
    nodes: AxeViolationNode[];
}

const SEVERITY_GATE: Array<NonNullable<AxeViolation['impact']>> = [
    'serious',
    'critical',
];

/**
 * Run axe against the current page. Logs all violations grouped by
 * impact, then asserts no `serious` or `critical` issues remain.
 * `exclude` is one element's selector, with its reason where it is declared.
 */
async function runA11yScan(page: Page, surfaceLabel: string, exclude?: string) {
    // ThemeProvider mounts after hydration: SSR seeds `data-theme="dark"`,
    // then a useEffect flips to whichever palette `prefers-color-scheme`
    // resolves to (Playwright's default is `light`). If axe runs during
    // that transition window, it samples a mix of dark-theme and
    // light-theme tokens against the in-flight cream backgrounds and
    // produces phantom contrast failures (e.g. `#737372` foregrounds
    // that match neither documented palette). Wait until the theme
    // attribute matches the emulated colorScheme so the scan runs on a
    // settled DOM.
    // Theme settle. Under CI load (multiple workers, dev server
    // compiling on demand) the post-hydration ThemeProvider effect
    // can run later than 10 s — the previous timeout caused
    // intermittent flakes on the coverage-page scan in particular,
    // which has heavy compute of its own. Bump to 20 s and tolerate
    // a no-show: if the attribute genuinely never settles, axe
    // still produces a reproducible report against whatever theme
    // IS in the DOM, which is more useful than a hard error.
    await page
        .waitForFunction(
            () => {
                const want = matchMedia('(prefers-color-scheme: dark)').matches
                    ? 'dark'
                    : 'light';
                return (
                    document.documentElement.getAttribute('data-theme') === want
                );
            },
            undefined,
            { timeout: 20_000 },
        )
        .catch(() => {
            /* settle window expired — axe runs against current DOM */
        });

    // Animation settle. Entry animations (R17's dashboard rise-in,
    // card fade-ins) leave elements mid-transition: axe then samples
    // a half-faded foreground against the background and reports a
    // phantom `color-contrast` failure — the `#6f6f6e` / `#777776`
    // greys that match no documented token, varying run-to-run with
    // exactly the timing-flake signature. Zero out every animation /
    // transition so each element snaps to its settled, fully-opaque
    // colour before the scan; the brief repaint pause lets the
    // recalculated styles land.
    await page.addStyleTag({
        content: `*, *::before, *::after {
            animation-duration: 0s !important;
            animation-delay: 0s !important;
            transition-duration: 0s !important;
            transition-delay: 0s !important;
        }`,
    });
    await page.waitForTimeout(150);

    const builder = new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        // See the docblock for why these are disabled.
        .disableRules(['region']);
    const results = await (exclude ? builder.exclude(exclude) : builder).analyze();

    const violations = results.violations as unknown as AxeViolation[];

    const byImpact = new Map<string, AxeViolation[]>();
    for (const v of violations) {
        const k = v.impact ?? 'unknown';
        const arr = byImpact.get(k) ?? [];
        arr.push(v);
        byImpact.set(k, arr);
    }

    if (violations.length > 0) {
        const lines: string[] = [
            '',
            `── axe report — ${surfaceLabel} (${page.url()}) ──`,
            `   total violations: ${violations.length}`,
        ];
        for (const sev of ['critical', 'serious', 'moderate', 'minor', 'unknown']) {
            const items = byImpact.get(sev) ?? [];
            if (items.length === 0) continue;
            lines.push(`   ${sev.padEnd(9)}: ${items.length}`);
        }
        for (const sev of ['critical', 'serious', 'moderate', 'minor', 'unknown']) {
            const items = byImpact.get(sev) ?? [];
            for (const v of items) {
                lines.push('');
                lines.push(`   [${sev}] ${v.id} — ${v.help}`);
                lines.push(`       ${v.helpUrl}`);
                for (const n of v.nodes.slice(0, 3)) {
                    lines.push(`       node: ${n.target.join(' › ')}`);
                }
                if (v.nodes.length > 3) {
                    lines.push(`       … and ${v.nodes.length - 3} more node(s)`);
                }
            }
        }

        console.log(lines.join('\n'));
    }

    // Hard fail on the severity gate; everything else is logged.
    const gating = violations.filter(
        (v) => v.impact !== null && SEVERITY_GATE.includes(v.impact),
    );

    expect(
        gating,
        `Found ${gating.length} ${SEVERITY_GATE.join('/')} accessibility violation(s) on ${surfaceLabel}. ` +
            `See console output above for rule IDs, help URLs, and DOM nodes.`,
    ).toEqual([]);
}

// ─── Unauthenticated surfaces ────────────────────────────────────

test.describe('a11y — unauthenticated', () => {
    test('login page has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, '/login', { timeout: 60_000 });
        await page.waitForSelector('input[type="email"][name="email"]', { timeout: 60_000 });
        await runA11yScan(page, 'login');
    });

    test('no-tenant page has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, '/no-tenant', { timeout: 60_000 });
        // /no-tenant is rendered by middleware in some flows and by a
        // page handler in others; assert on the heading text rather
        // than a specific selector path so both shapes pass.
        await page.waitForSelector('h1, h2', { timeout: 30_000 });
        await runA11yScan(page, 'no-tenant');
    });
});

// ─── Authenticated surfaces (admin@acme.com on acme-corp) ────────

test.describe('a11y — authenticated tenant pages', () => {
    let tenantSlug: string;

    test.beforeEach(async ({ page }) => {
        tenantSlug = await loginAndGetTenant(page);
    });

    test('dashboard has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `/t/${tenantSlug}/dashboard`);
        await page.waitForSelector('#kpi-grid, [aria-label="Dashboard"], h1', { timeout: 30_000 });
        await runA11yScan(page, 'dashboard');
    });

    test('controls list has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `/t/${tenantSlug}/controls`);
        // DataTable mounts its <table> after data resolves; wait on
        // the table itself or a data-testid.
        await page.waitForSelector('table, [data-testid="controls-table"]', { timeout: 30_000 });
        await runA11yScan(page, 'controls list');
    });

    test('risks list has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `/t/${tenantSlug}/risks`);
        await page.waitForSelector('table, h1', { timeout: 30_000 });
        await runA11yScan(page, 'risks list');
    });

    test('tasks list has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `/t/${tenantSlug}/tasks`);
        await page.waitForSelector('table, [data-testid="tasks-table"], h1', { timeout: 30_000 });
        await runA11yScan(page, 'tasks list');
    });

    test('coverage page has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `/t/${tenantSlug}/coverage`);
        await page.waitForSelector('h1', { timeout: 30_000 });
        await runA11yScan(page, 'coverage');
    });
});

// ─── A list that the seed leaves empty ───────────────────────────

test.describe('a11y — the evidence list', () => {
    /**
     * The seed makes no evidence, and an empty list draws no table: for as long
     * as this scan ran on the seeded workspace it met a heading and a drawing,
     * while every list with one row had sort buttons without a name. The row is
     * made in a workspace of its own, because this file only reads the shared one.
     */
    test('evidence list has no critical/serious WCAG violations', async ({ page }) => {
        const workspace = await createIsolatedTenant({ namePrefix: 'a11y-evidence' });
        const tenantSlug = await signInAs(page, workspace);
        const title = 'A note that the list shows';
        const made = await page.request.post(`/api/t/${tenantSlug}/evidence`, {
            data: { title, type: 'TEXT', content: 'What the note says.' },
        });
        expect(made.status(), await made.text()).toBe(201);

        await safeGoto(page, `/t/${tenantSlug}/evidence`);
        await reloadUntilVisible(page, page.locator('#evidence-table tbody').getByText(title));
        // The account button shows the initials of whoever signed in: see its note.
        await runA11yScan(page, 'evidence list', ACCOUNT_BUTTON);
    });
});

// ─── Modal / interactive surfaces ────────────────────────────────

test.describe('a11y — interactive overlays', () => {
    test('create-control modal has no critical/serious WCAG violations', async ({ page }) => {
        const tenantSlug = await loginAndGetTenant(page);
        await safeGoto(page, `/t/${tenantSlug}/controls`);
        await page.waitForSelector('table, [data-testid="controls-table"]', { timeout: 30_000 });

        // Open the create-control modal via the canonical id
        // selector (`#new-control-btn`). The previous text-/data-
        // testid-multi-selector chain raced the toolbar render in
        // some seeded states, tripping the conditional `test.skip`
        // and leaving the surface uncovered. The id is wired into
        // ControlsClient.tsx directly and is the same selector
        // create-control-modal.spec.ts uses.
        const newControlBtn = page.locator('#new-control-btn');
        await expect(newControlBtn).toBeVisible({ timeout: 30_000 });
        await newControlBtn.click();

        // Modal renders a dialog with role="dialog". Wait for it
        // before scanning so axe sees the trapped focus + modal DOM.
        await page.waitForSelector('[role="dialog"]', { timeout: 15_000 });

        await runA11yScan(page, 'create-control modal');
    });
});

// ─── The PM module (pm-owner@acme.com on acme-projects) ──────────
//
// One test per surface, as above, over the seeded project SITE. The board has
// a stricter scan of its own, at each step of a move (pm-board-accessibility).

test.describe('a11y — PM module', () => {
    const base = `/t/${PM_SEED_WORKSPACE}/pm`;
    const FIRST_ITEM = 'Redesign the home page';

    test.beforeEach(async ({ page }) => {
        await signIn(page, PM_OWNER);
    });

    test('My Work has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, base);
        await expect(page.getByTestId('pm-my-work').getByText(FIRST_ITEM).first()).toBeVisible({ timeout: 30_000 });
        await runA11yScan(page, 'PM My Work', ACCOUNT_BUTTON);
    });

    test('project list has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `${base}/projects/SITE?layout=list`);
        await expect(page.getByTestId('pm-work-items-table').getByText(FIRST_ITEM)).toBeVisible({ timeout: 30_000 });
        await runA11yScan(page, 'PM project list', ACCOUNT_BUTTON);
    });

    test('project board has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `${base}/projects/SITE?layout=board`);
        await expect(page.getByTestId('pm-work-item-board').getByText(FIRST_ITEM)).toBeVisible({ timeout: 30_000 });
        await runA11yScan(page, 'PM project board', ACCOUNT_BUTTON);
    });

    test('project timeline has no critical/serious WCAG violations', async ({ page }) => {
        await safeGoto(page, `${base}/projects/SITE?layout=timeline`);
        await expect(page.getByRole('main').getByText(FIRST_ITEM).first()).toBeVisible({ timeout: 30_000 });
        await runA11yScan(page, 'PM project timeline', ACCOUNT_BUTTON);
    });

    test('page has no critical/serious WCAG violations', async ({ page }) => {
        const { pages } = await pmApi(page, PM_SEED_WORKSPACE)<{ pages: Array<{ id: string; title: string }> }>('GET', '/pages?scope=workspace');
        const handbook = pages.find((p) => p.title === 'Team handbook')!;
        await safeGoto(page, `${base}/pages/${handbook.id}`);
        await expect(page.getByRole('heading', { name: 'Team handbook' })).toBeVisible({ timeout: 30_000 });
        await runA11yScan(page, 'PM page', ACCOUNT_BUTTON);
    });

    test('dashboard has no critical/serious WCAG violations', async ({ page }) => {
        const { dashboards } = await pmApi(page, PM_SEED_WORKSPACE)<{ dashboards: Array<{ id: string; name: string }> }>('GET', '/dashboards');
        const relaunch = dashboards.find((d) => d.name === 'Relaunch')!;
        await safeGoto(page, `${base}/analytics/dashboards/${relaunch.id}`);
        await expect(page.getByRole('main').getByText('Open work').first()).toBeVisible({ timeout: 30_000 });
        await runA11yScan(page, 'PM dashboard', ACCOUNT_BUTTON);
    });
});
