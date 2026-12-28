/**
 * The axe scan of `a11y.spec.ts`, for a journey that has a page in a state no
 * other spec can reach cheaply: a refused import needs an accepted request.
 */
import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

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
export async function runA11yScan(page: Page, surfaceLabel: string, exclude?: string) {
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
        // See the docblock of `a11y.spec.ts` for why these are disabled.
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
