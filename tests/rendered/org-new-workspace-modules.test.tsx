/**
 * THE NEW-WORKSPACE FORM CHOOSES THE ORGANIZATION'S MODULES, THEN SHOWS THE
 * SERVER'S REVIEW OF THE ACCESS (Inflect Business P12.3b).
 *
 *   1. Every module the organization holds is offered, chosen by default, and
 *      the request names exactly the ones left chosen, in registry order.
 *   2. A successful create shows the review the SERVER answered (who reaches
 *      the workspace, the compliance product, each module's access, a seats
 *      note when one waits for a seat) and navigates nowhere until "Open
 *      workspace" is pressed.
 *   3. In explicit module mode no framework is offered, and the workspace
 *      opens on the first module the creator holds in full, else on its
 *      tasks: never the compliance dashboard, which that mode refuses.
 *   4. A response without a review keeps the old redirect.
 */
import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.setTimeout(60_000);

const pushMock = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: pushMock, refresh: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/acme/tenants/new',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const resolve = (path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const make = (ns: string) => (key: string) => {
        const v = resolve(`${ns}.${key}`);
        return typeof v === 'string' ? v : key;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});
const refreshClaims = jest.fn(async () => undefined);
jest.mock('@/lib/auth/refresh-session-claims', () => ({ refreshSessionClaims: () => refreshClaims() }));

import { NewTenantForm } from '@/app/org/[orgSlug]/(app)/tenants/new/NewTenantForm';
import type { NewWorkspaceAccessReview } from '@/app-layer/usecases/org-tenants';

const REVIEW = (
    require('../../messages/en.json') as { org: { newTenant: { review: Record<string, Record<string, string> | string> } } }
).org.newTenant.review as { access: Record<string, string>; complianceIncluded: string; complianceExcluded: string };

const sent: Array<Record<string, unknown>> = [];

function stubCreate(body: { tenant: { slug: string; name?: string }; access?: NewWorkspaceAccessReview | null }) {
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async (_url: string, init?: { body?: string }) => {
        sent.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return { ok: true, status: 201, json: async () => body };
    }) as unknown as typeof fetch;
}

beforeEach(() => {
    pushMock.mockReset();
    refreshClaims.mockClear();
    sent.length = 0;
});
afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
});

async function create(
    props: { modules?: Array<'CRM' | 'ERP' | 'PM'>; modulesOnly?: boolean },
    leaveOut: Array<'CRM' | 'ERP'> = [],
) {
    const user = userEvent.setup();
    render(<NewTenantForm orgSlug="acme" {...props} />);
    await user.type(screen.getByTestId('org-new-tenant-name'), 'Acme EU');
    for (const m of leaveOut) await user.click(screen.getByTestId(`org-new-tenant-module-${m}`));
    await user.click(screen.getByTestId('org-new-tenant-submit'));
    return user;
}

it('offers every module the organization holds, each chosen by default', () => {
    render(<NewTenantForm orgSlug="acme" modules={['CRM', 'ERP']} />);
    expect(screen.getByTestId('org-new-tenant-modules')).toBeInTheDocument();
    expect(screen.getByTestId('org-new-tenant-module-CRM')).toHaveAttribute('data-state', 'checked');
    expect(screen.getByTestId('org-new-tenant-module-ERP')).toHaveAttribute('data-state', 'checked');
    // A legacy-mode organization still offers its frameworks beside them.
    expect(screen.getByTestId('org-new-tenant-framework-group')).toBeInTheDocument();
    expect(screen.queryByTestId('org-new-tenant-modules-only')).toBeNull();
});

it('an organization holding no modules offers no choice and sends none', async () => {
    stubCreate({ tenant: { slug: 'acme-eu' } });
    await create({});
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/t/acme-eu/dashboard'));
    expect(screen.queryByTestId('org-new-tenant-modules')).toBeNull();
    expect(sent[0]).not.toHaveProperty('modules');
});

it('sends exactly the modules left chosen, and shows the server\'s review before going anywhere', async () => {
    stubCreate({
        tenant: { slug: 'acme-eu', name: 'Acme EU' },
        access: {
            mode: 'LEGACY',
            creatorRole: 'OWNER',
            provisionedAdmins: 2,
            modules: [
                { module: 'CRM', access: 'NEEDS_SEAT' },
                { module: 'ERP', access: 'SWITCHED_OFF' },
            ],
        },
    });
    const user = await create({ modules: ['CRM', 'ERP'] }, ['ERP']);

    const review = await screen.findByTestId('org-new-tenant-review');
    expect(sent[0]).toMatchObject({ name: 'Acme EU', slug: 'acme-eu', modules: ['CRM'] });
    expect(refreshClaims).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();

    expect(review).toHaveTextContent(REVIEW.complianceIncluded);
    expect(screen.getByTestId('org-new-tenant-review-module-CRM')).toHaveTextContent(REVIEW.access.NEEDS_SEAT);
    expect(screen.getByTestId('org-new-tenant-review-module-ERP')).toHaveTextContent(REVIEW.access.SWITCHED_OFF);
    const seats = screen.getByTestId('org-new-tenant-review-seats');
    expect(seats.querySelector('a')).toHaveAttribute('href', '/org/acme/modules');

    await user.click(screen.getByTestId('org-new-tenant-review-open'));
    // "Choose later" was left: a legacy-mode workspace opens on its dashboard.
    expect(pushMock).toHaveBeenCalledWith('/t/acme-eu/dashboard');
});

it('a review with every module held in full carries no seats note', async () => {
    stubCreate({
        tenant: { slug: 'acme-eu' },
        access: {
            mode: 'LEGACY',
            creatorRole: 'OWNER',
            provisionedAdmins: 0,
            modules: [
                { module: 'CRM', access: 'FULL' },
                { module: 'ERP', access: 'FULL' },
            ],
        },
    });
    await create({ modules: ['CRM', 'ERP'] });
    await screen.findByTestId('org-new-tenant-review');
    expect(sent[0]).toMatchObject({ modules: ['CRM', 'ERP'] });
    expect(screen.queryByTestId('org-new-tenant-review-seats')).toBeNull();
});

it('explicit module mode offers no framework and opens on the first module held in full', async () => {
    stubCreate({
        tenant: { slug: 'acme-eu' },
        access: {
            mode: 'EXPLICIT',
            creatorRole: 'OWNER',
            provisionedAdmins: 1,
            modules: [
                { module: 'CRM', access: 'NEEDS_SEAT' },
                { module: 'ERP', access: 'FULL' },
            ],
        },
    });
    render(<NewTenantForm orgSlug="acme" modules={['CRM', 'ERP']} modulesOnly />);
    expect(screen.queryByTestId('org-new-tenant-framework-group')).toBeNull();
    expect(screen.getByTestId('org-new-tenant-modules-only')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByTestId('org-new-tenant-name'), 'Acme EU');
    await user.click(screen.getByTestId('org-new-tenant-submit'));
    const review = await screen.findByTestId('org-new-tenant-review');
    expect(review).toHaveTextContent(REVIEW.complianceExcluded);

    await user.click(screen.getByTestId('org-new-tenant-review-open'));
    expect(pushMock).toHaveBeenCalledWith('/t/acme-eu/erp');
});

it('explicit module mode with no module held in full opens on the workspace\'s tasks', async () => {
    stubCreate({
        tenant: { slug: 'acme-eu' },
        access: { mode: 'EXPLICIT', creatorRole: 'OWNER', provisionedAdmins: 0, modules: [] },
    });
    // An explicit-mode organization holding nothing still reviews the result.
    const user = await create({ modulesOnly: true });
    await screen.findByTestId('org-new-tenant-review');
    expect(sent[0]).not.toHaveProperty('modules');
    await user.click(screen.getByTestId('org-new-tenant-review-open'));
    expect(pushMock).toHaveBeenCalledWith('/t/acme-eu/tasks');
    expect(pushMock).not.toHaveBeenCalledWith('/t/acme-eu/dashboard');
});

it('a response without a review keeps the direct redirect', async () => {
    stubCreate({ tenant: { slug: 'acme-eu' }, access: null });
    await create({ modules: ['CRM'] });
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/t/acme-eu/dashboard'));
    expect(screen.queryByTestId('org-new-tenant-review')).toBeNull();
});
