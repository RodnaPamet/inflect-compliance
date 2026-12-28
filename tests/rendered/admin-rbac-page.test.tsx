/**
 * #4821 — Roles & Access says roles and permissions in words, tells an active
 * member from a deactivated, removed or invited one, and shows a member's
 * custom role.
 */
import * as React from 'react';
import { render, screen, cleanup, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

const EN = jest.requireActual('../../messages/en.json') as Record<string, unknown> & {
    roles: Record<string, string>;
    admin: { resourceLabels: Record<string, string>; roles: { actions: Record<string, string> }; rbac: { status: Record<string, string> } };
};

jest.mock('next-intl/server', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const lookup = (o: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>((acc, k) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[k] : undefined), o);
    return {
        __esModule: true,
        getTranslations: async (ns: string) => {
            const bag = lookup(en, ns);
            const t = (key: string, values?: Record<string, unknown>) => {
                const v = lookup(bag, key);
                if (typeof v !== 'string') return key;
                return v.replace(/\{(\w+)\}/g, (_m, k: string) => String(values?.[k] ?? ''));
            };
            t.rich = (key: string, values?: Record<string, unknown>) => t(key, values);
            t.has = (key: string) => typeof lookup(bag, key) === 'string';
            return t;
        },
    };
});

/** The modules the workspace holds, for one test. */
let mockHeldModules: string[] = [];
jest.mock('@/app/t/[tenantSlug]/(app)/admin/_lib/admin-page-gate', () => ({
    gateAdminPage: async () => ({
        allowed: true,
        ctx: { tenantId: 't1', role: 'ADMIN', heldModules: mockHeldModules },
        tenantSlug: 'acme',
    }),
}));

const membership = (id: string, over: Record<string, unknown>) => ({
    id,
    role: 'EDITOR',
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01'),
    user: { id: `u-${id}`, name: `Person ${id}`, email: `${id}@acme.test` },
    customRole: null,
    ...over,
});
/** Members beyond the four below, for one test. */
let mockAlso: ReturnType<typeof membership>[] = [];
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenant: { findUnique: async () => ({ name: 'Acme' }) },
        tenantMembership: {
            findMany: async () => [
                ...mockAlso,
                membership('a', { role: 'OWNER' }),
                membership('b', { status: 'DEACTIVATED' }),
                membership('c', { role: 'READER', customRole: { name: 'Auditor lite' } }),
                membership('d', { role: 'AI_ADMIN', status: 'INVITED' }),
            ],
        },
    },
}));
jest.mock('@/components/nav/BackAffordance', () => ({ BackAffordance: () => null }));
jest.mock('@/components/layout/PageBreadcrumbs', () => ({ PageBreadcrumbs: () => null }));

import RbacPage from '@/app/t/[tenantSlug]/(app)/admin/rbac/page';

afterEach(() => {
    cleanup();
    mockAlso = [];
    mockHeldModules = [];
});

async function renderPage() {
    const el = await RbacPage({ params: Promise.resolve({ tenantSlug: 'acme' }) });
    return render(<NextIntlClientProvider locale="en" messages={EN}>{el}</NextIntlClientProvider>);
}

it('labels the role columns, the domains and the actions, not the stored keys', async () => {
    await renderPage();
    const matrix = document.querySelector('table.data-table') as HTMLElement;
    const heads = within(matrix).getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads).toEqual(expect.arrayContaining([EN.roles.OWNER, EN.roles.AI_ADMIN]));
    expect(heads).not.toContain('AI_ADMIN');
    expect(within(matrix).getAllByText(EN.admin.resourceLabels.admin).length).toBeGreaterThan(0);
    expect(within(matrix).queryByText('compliance_dsar_manage')).toBeNull();
    expect(document.getElementById('rbac-your-role')).toHaveTextContent(EN.roles.ADMIN);
});

it('tells each membership\'s status, so a deactivated person is not read as active', async () => {
    await renderPage();
    expect(screen.getByTestId('rbac-status-a')).toHaveTextContent(EN.admin.rbac.status.ACTIVE);
    expect(screen.getByTestId('rbac-status-b')).toHaveTextContent(EN.admin.rbac.status.DEACTIVATED);
    expect(screen.getByTestId('rbac-status-d')).toHaveTextContent(EN.admin.rbac.status.INVITED);
});

it('shows a member\'s custom role beside the built-in one', async () => {
    await renderPage();
    expect(screen.getByTestId('rbac-custom-role-c')).toHaveTextContent('Auditor lite');
    expect(screen.queryByTestId('rbac-custom-role-a')).toBeNull();
});

it('shows a phone one role at a time, and the six-column table from md up, from the same rows', async () => {
    await renderPage();
    const matrix = screen.getByTestId('rbac-matrix');
    expect(matrix.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'md:block']));
    const phone = screen.getByTestId('rbac-by-role');
    expect(phone.parentElement!.className.split(' ')).toContain('md:hidden');

    // Every row of the table is a line in the phone list, and each role tab is a column.
    const rows = matrix.querySelectorAll('tbody tr').length;
    expect(phone.querySelectorAll('[data-testid^="rbac-permission-"]')).toHaveLength(rows);
    expect(within(phone).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(
        expect.arrayContaining([EN.roles.OWNER, EN.roles.AI_ADMIN]),
    );
    // It opens on the viewer's own role (ADMIN here).
    expect(within(phone).getByRole('tab', { name: EN.roles.ADMIN })).toHaveAttribute('aria-selected', 'true');
});

it('gives a guest of a project a column where somebody is one, and it holds nothing (module map, 8.4g)', async () => {
    const heads = () => within(document.querySelector('table.data-table') as HTMLElement).getAllByRole('columnheader').map((h) => h.textContent);
    await renderPage();
    expect(heads()).not.toContain(EN.roles.PROJECT_GUEST);
    cleanup();
    mockAlso = [membership('g', { role: 'PROJECT_GUEST' })];
    await renderPage();
    const at = heads().indexOf(EN.roles.PROJECT_GUEST!);
    expect(at).toBeGreaterThan(0);
    const cells = [...document.querySelectorAll('table.data-table tbody tr')].map((row) => row.children[at]!);
    expect(cells.length).toBeGreaterThan(20);
    expect(cells.filter((cell) => cell.querySelector('svg') !== null)).toEqual([]);
});

describe('a module\'s rows', () => {
    const domains = () =>
        [...screen.getByTestId('rbac-by-role').querySelectorAll('[data-testid^="rbac-permission-"]')].map(
            (row) => row.getAttribute('data-testid')!.slice('rbac-permission-'.length).split('.')[0]!,
        );
    const pmDomains = () => domains().filter((d) => d === 'pm' || d.startsWith('pm_'));

    it('stand only where the workspace holds the module', async () => {
        await renderPage();
        expect(domains()).toContain('controls');
        expect(domains()).not.toContain('crm');
        expect(domains().filter((d) => d.startsWith('erp'))).toEqual([]);
        cleanup();
        mockHeldModules = ['CRM'];
        await renderPage();
        expect(domains()).toContain('crm');
        expect(domains().filter((d) => d.startsWith('erp'))).toEqual([]);
    });

    // Every built-in role read "Not allowed" for all of them, an owner's too,
    // under the stored names: a role there is given by the module itself.
    it('are left out for a module with roles of its own, and the page says where those are given', async () => {
        await renderPage();
        expect(pmDomains()).toEqual([]);
        expect(screen.queryByTestId('rbac-module-note-PM')).toBeNull();
        cleanup();
        mockHeldModules = ['PM'];
        await renderPage();
        expect(pmDomains()).toEqual([]);
        expect(screen.getByTestId('rbac-module-note-PM')).toHaveTextContent('Members & Roles');
        expect(screen.queryByTestId('rbac-module-note-CRM')).toBeNull();
    });

    it('never show a stored name: every domain and action on the page has its words in both languages', async () => {
        const BG = jest.requireActual('../../messages/bg.json') as typeof EN;
        mockHeldModules = ['CRM', 'ERP', 'PM'];
        await renderPage();
        const rows = [...screen.getByTestId('rbac-by-role').querySelectorAll('[data-testid^="rbac-permission-"]')].map(
            (row) => row.getAttribute('data-testid')!.slice('rbac-permission-'.length).split('.') as [string, string],
        );
        expect(rows.length).toBeGreaterThan(50);
        for (const words of [EN, BG]) {
            expect(rows.filter(([domain]) => words.admin.resourceLabels[domain] === undefined)).toEqual([]);
            expect(rows.filter(([, action]) => words.admin.roles.actions[action] === undefined)).toEqual([]);
        }
    });
});
