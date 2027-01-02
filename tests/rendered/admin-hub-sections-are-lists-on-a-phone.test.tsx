/**
 * The admin hub's sections are lists on a phone (#5924).
 *
 * Each section of `/admin` is a group of links to admin pages — up to six.
 * Laid out as a wrapping row of pills, a phone put them on three or four
 * ragged lines (the whole-product audit's "button group on 3+ lines"). Below
 * `sm` a section is now a column of full-width rows, one destination per
 * line; from `sm` up it is the wrapping row it was.
 *
 * jsdom applies no media query, so the classes that make each layout are what
 * is asserted, on the real page rendered the way Next renders it.
 */
import { render, screen, within } from '@testing-library/react';
import { makeRequestContext } from '../helpers/make-context';

// The caller's context; a case may change it (the modules it holds, a key).
const mockCtx: { shape: (ctx: ReturnType<typeof makeRequestContext>) => ReturnType<typeof makeRequestContext> } = {
    shape: (ctx) => ctx,
};
jest.mock('@/app/t/[tenantSlug]/(app)/admin/_lib/admin-page-gate', () => ({
    __esModule: true,
    gateAdminPage: async () => ({ allowed: true, ctx: mockCtx.shape(makeRequestContext('OWNER')), tenantSlug: 'acme' }),
}));

// The hub reads the workspace's product edition to decide which destinations
// to offer; the whole product unless a case says otherwise, and the reader's
// database client stays out of the DOM test.
const mockEdition = { value: 'COMPLIANCE' };
jest.mock('@/lib/edition/tenant-edition', () => ({
    readTenantEdition: async () => mockEdition.value,
}));
// The workspace's module policy, read from the database beside the edition.
jest.mock('@/lib/server/module-grants.server', () => ({
    __esModule: true,
    readTenantModulePolicy: async () => 'LEGACY',
}));
jest.mock('@/components/theme/ThemeToggle', () => ({ ThemeToggle: () => null }));

// The workspace-language toggle the hub's header shows an `admin.manage`
// holder reads the stored language from the database; it has its own tests.
// The financial year end setting (#6017) reads the stored value the same
// way; it has its own tests.
jest.mock('@/app-layer/usecases/financial-year-end', () => ({
    __esModule: true,
    getFinancialYearEnd: async () => ({ financialYearEnd: null }),
}));
jest.mock('@/app-layer/usecases/notes-vault', () => ({
    __esModule: true,
    readNotesVault: async () => ({ search: { searchable: false, why: 'NOTES_NOT_MEASURED' }, vault: null }),
}));
jest.mock('@/app-layer/usecases/workspace-language', () => ({
    __esModule: true,
    getWorkspaceLanguage: async () => ({ defaultLocale: 'en' }),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/WorkspaceLanguageToggle', () => ({
    __esModule: true,
    WorkspaceLanguageToggle: () => null,
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/FinancialYearEndSetting', () => ({
    __esModule: true,
    FinancialYearEndSetting: () => null,
}));

jest.mock('next-intl/server', () => {
    const lookup = (bag: unknown, key: string): unknown =>
        key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), bag);
    return {
        __esModule: true,
        getTranslations: async (ns: string) => {
            const en = require('../../messages/en.json') as Record<string, unknown>;
            const bag = lookup(en, ns);
            return (key: string) => {
                const v = lookup(bag, key);
                return typeof v === 'string' ? v : key;
            };
        },
    };
});

import AdminPage from '@/app/t/[tenantSlug]/(app)/admin/page';

async function renderHub() {
    const ui = await AdminPage({ params: Promise.resolve({ tenantSlug: 'acme' }) });
    return render(ui);
}

describe('the admin hub on a phone', () => {
    it('every section is a column below sm and a wrapping row from sm up', async () => {
        await renderHub();
        const groups = screen.getAllByTestId('admin-hub-section-links');
        // Every section renders one group; at least one has the six links the
        // audit found on three lines.
        expect(groups.length).toBeGreaterThan(5);
        expect(Math.max(...groups.map((g) => g.children.length))).toBeGreaterThanOrEqual(6);
        for (const group of groups) {
            const classes = group.className.split(/\s+/);
            expect(classes).toEqual(expect.arrayContaining(['flex', 'flex-col', 'sm:flex-row', 'sm:flex-wrap']));
            expect(classes).not.toContain('flex-wrap');
        }
    });

    it('every link is a full-width, left-aligned row below sm, and still goes where it went', async () => {
        await renderHub();
        for (const group of screen.getAllByTestId('admin-hub-section-links')) {
            for (const link of within(group).getAllByRole('link')) {
                expect(link.className.split(/\s+/)).toEqual(expect.arrayContaining(['max-sm:w-full', 'max-sm:justify-start']));
                expect(link.getAttribute('href')).toMatch(/^\/t\/acme\/admin\//);
            }
        }
        expect(document.getElementById('members-pill-btn')?.getAttribute('href')).toBe('/t/acme/admin/members');
    });
});

describe('the admin hub in an audit-edition workspace (Infleqt Audit 0c)', () => {
    afterEach(() => {
        mockEdition.value = 'COMPLIANCE';
    });

    const hubLinks = () =>
        screen
            .getAllByTestId('admin-hub-section-links')
            .flatMap((group) => within(group).getAllByRole('link').map((a) => a.getAttribute('href') ?? ''));

    it('offers only destinations the edition lists, and draws no empty section', async () => {
        mockEdition.value = 'AUDIT';
        await renderHub();
        const links = hubLinks();
        expect(links).toEqual(expect.arrayContaining(['/t/acme/admin/members', '/t/acme/admin/external-auditors']));
        for (const hidden of ['integrations', 'ai-features', 'billing', 'mcp', 'trust-center', 'vendor-templates']) {
            expect(links).not.toContain(`/t/acme/admin/${hidden}`);
        }
        for (const group of screen.getAllByTestId('admin-hub-section-links')) {
            expect(group.children.length).toBeGreaterThan(0);
        }
    });

    it('offers every destination in any other workspace', async () => {
        await renderHub();
        expect(hubLinks()).toEqual(
            expect.arrayContaining(['/t/acme/admin/integrations', '/t/acme/admin/ai-features', '/t/acme/admin/billing']),
        );
    });
});

describe("the admin hub and a module's section of the console (P04.2c, U24)", () => {
    afterEach(() => {
        mockCtx.shape = (ctx) => ctx;
    });

    const crmLink = () => document.getElementById('admin-crm-pill-btn');

    it('offers CRM pipeline stages, products, quote settings, the order policy, the stock system, accounting connections, mailbox and calendar connections and booking schedules, under the module name, where the workspace holds CRM and the person holds the keys', async () => {
        mockCtx.shape = (ctx) => ({ ...ctx, heldModules: ['CRM'] });
        await renderHub();
        expect(crmLink()?.getAttribute('href')).toBe('/t/acme/admin/crm');
        expect(crmLink()?.textContent).toBe('Pipeline stages');
        const section = within(screen.getByRole('region', { name: 'CRM' })).getAllByRole('link');
        expect(section.map((a) => a.getAttribute('href'))).toEqual([
            '/t/acme/admin/crm',
            '/t/acme/admin/crm/products',
            '/t/acme/admin/crm/quote-settings',
            '/t/acme/admin/crm/order-settings',
            '/t/acme/admin/crm/stock',
            '/t/acme/admin/crm/delivery-notes',
            '/t/acme/admin/crm/accounting',
            '/t/acme/admin/crm/channels',
            '/t/acme/admin/crm/booking-schedules',
            '/t/acme/admin/crm/automation-rules',
            '/t/acme/admin/crm/rule-templates',
            '/t/acme/admin/crm/record-handover',
        ]);
    });

    it('offers nothing of CRM where the workspace does not hold it', async () => {
        await renderHub();
        expect(crmLink()).toBeNull();
        expect(screen.queryByRole('region', { name: 'CRM' })).toBeNull();
    });

    it('offers only the accounting connections to finance without crm.team_manage (P07.2b)', async () => {
        mockCtx.shape = (ctx) => ({
            ...ctx,
            heldModules: ['CRM'],
            appPermissions: { ...ctx.appPermissions, crm: { ...ctx.appPermissions.crm, team_manage: false, finance_review: true } },
        });
        await renderHub();
        expect(crmLink()).toBeNull();
        const section = within(screen.getByRole('region', { name: 'CRM' })).getAllByRole('link');
        expect(section.map((a) => a.getAttribute('href'))).toEqual(['/t/acme/admin/crm/accounting']);
    });

    it('offers nothing of CRM to a person without crm.team_manage or crm.finance_review', async () => {
        mockCtx.shape = (ctx) => ({
            ...ctx,
            heldModules: ['CRM'],
            appPermissions: { ...ctx.appPermissions, crm: { ...ctx.appPermissions.crm, team_manage: false, finance_review: false } },
        });
        await renderHub();
        expect(crmLink()).toBeNull();
        expect(screen.queryByRole('region', { name: 'CRM' })).toBeNull();
    });
});
