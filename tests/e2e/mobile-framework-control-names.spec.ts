/**
 * Long control names on a framework's Coverage tab, on a phone.
 *
 * The evidence-gap and inherited-coverage panels link the controls behind a
 * requirement by code and name. On a 360 px screen a long name used to run past
 * the card, and the page clips what overflows below `md`, so its end could be
 * neither read nor scrolled to. It wraps now.
 *
 * The two answers are supplied here, because what is held is layout: the seed
 * has no control with a long name, no evidence about to lapse, and the panel is
 * off by default. Read-only, on the shared seeded tenant.
 */
import { test, expect, type Locator } from '@playwright/test';
import { loginAndGetTenant, safeGoto } from './e2e-utils';
import { MOBILE_E2E_CONFIGS } from './mobile-ratchet';
import { phoneContext } from './mobile-support';

const control = {
    code: 'A.5.23',
    name: 'Информационна сигурност при използване на облачни услуги от външни доставчици',
};
const WHOLE_NAME = `${control.code} · ${control.name}`;

const gapControl = (id: string, cause: 'RETENTION_SWEEP' | 'REVIEW_DUE') => ({
    controlId: id,
    ...control,
    supportNow: 1,
    evidence: [
        {
            evidenceId: `e-${id}`,
            linkId: `l-${id}`,
            title: 'Доклад от прегледа на доставчиците на облачни услуги за последното тримесечие',
            retentionUntil: '2027-01-25T00:00:00.000Z',
            expiredAt: null,
            nextReviewDate: '2027-01-25T00:00:00.000Z',
            cause,
        },
    ],
});
const gapRequirement = (controlId: string) => ({
    requirementId: `r-${controlId}`,
    frameworkKey: 'ISO27001',
    code: '5.23',
    title: 'Information security for use of cloud services',
    section: null,
    via: 'DIRECT',
    controlIds: [controlId],
    witness: { controlId, linkId: 'l', linkedRequirementId: `r-${controlId}` },
});

const EVIDENCE_GAPS = {
    enabled: true,
    framework: { key: 'ISO27001', name: 'ISO/IEC 27001' },
    horizonDays: 30,
    now: '2027-01-15T12:00:00.000Z',
    horizon: '2027-02-14T12:00:00.000Z',
    status: 'GAPS',
    truncated: false,
    controls: [gapControl('c-1', 'RETENTION_SWEEP')],
    requirements: [gapRequirement('c-1')],
    reviewDue: { controls: [gapControl('c-2', 'REVIEW_DUE')], requirements: [gapRequirement('c-2')] },
};

const INHERITED = {
    framework: { key: 'ISO27001', name: 'ISO/IEC 27001' },
    total: 1,
    summary: { direct: 0, partiallyCovered: 1, reviewNeeded: 0, notCovered: 0 },
    sourceFrameworks: [{ key: 'SOC2', name: 'SOC 2', requirements: 1 }],
    requirements: [
        {
            code: '5.23',
            title: 'Information security for use of cloud services',
            section: null,
            status: 'PARTIALLY_COVERED',
            routes: [
                {
                    frameworkKey: 'SOC2',
                    frameworkName: 'SOC 2',
                    requirementCode: 'CC9.2',
                    requirementTitle: 'Vendor risk management',
                    strength: 'INTERSECT',
                    controls: [{ id: 'c-1', ...control }],
                },
            ],
        },
    ],
    truncated: false,
    truncatedBy: [],
};

/** Every link naming the control is inside `card`, whole, and on more than one line. */
async function expectNamesInside(card: Locator, links: number): Promise<void> {
    const names = card.getByRole('link', { name: WHOLE_NAME, exact: true });
    await expect(names).toHaveCount(links);
    const edges = await card.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, screen: document.documentElement.clientWidth };
    });
    for (let i = 0; i < links; i++) {
        const link = await names.nth(i).evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, lines: el.getClientRects().length };
        });
        expect(link.left).toBeGreaterThanOrEqual(edges.left);
        expect(link.right, `link ${i} ends at ${link.right}, the card at ${edges.right}`).toBeLessThanOrEqual(edges.right);
        expect(link.lines, `link ${i} does not wrap, so it proves nothing`).toBeGreaterThan(1);
    }
    expect(edges.right).toBeLessThanOrEqual(edges.screen);
}

for (const config of MOBILE_E2E_CONFIGS) {
    test(`a long control name wraps inside the Coverage tab's panels — ${config}`, async ({ browser }, testInfo) => {
        const context = await phoneContext(browser, config, testInfo);
        try {
            const page = await context.newPage();
            const slug = await loginAndGetTenant(page);
            await page.route(/\/frameworks\/ISO27001\/evidence-gaps$/, (route) => route.fulfill({ json: EVIDENCE_GAPS }));
            await page.route(/\/frameworks\/ISO27001\?action=inherited-coverage$/, (route) => route.fulfill({ json: INHERITED }));

            await safeGoto(page, `/t/${slug}/frameworks/ISO27001`);
            await page.locator('#tab-coverage').click();

            const gaps = page.locator('#evidence-gap-panel');
            await expect(gaps).toBeVisible({ timeout: 30_000 });
            // Under the requirement, in the list of losses, and in the re-review list.
            await expectNamesInside(gaps, 3);

            const inherited = page.locator('#inherited-coverage-panel');
            await expect(inherited).toBeVisible();
            await expectNamesInside(inherited, 1);
        } finally {
            await context.close();
        }
    });
}
