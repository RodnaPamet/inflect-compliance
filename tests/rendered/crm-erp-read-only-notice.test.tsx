/**
 * CRM and ERP while the workspace may only read them (#6858): each page of the
 * module says that it can be read and not changed, and why. Their buttons are
 * gone then, and nobody was told. Their settings say it by themselves: each asks
 * for a right to write, so all of them are "Closed for now" (`admin-page-gate`).
 * The project module's own pages are in `pm-module-read-only.test.tsx`.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    redirect: jest.fn(),
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm',
    useSearchParams: () => new URLSearchParams(),
}));
// The layouts ask the server these; what they draw is asked here.
jest.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'u-ana' } }) }));
jest.mock('@/lib/modules/module-page', () => ({ modulePageRefusalTarget: async () => null }));
// A server component of its own: whether ERP is a rehearsal or on hold is asked in the cut-over screens' test.
jest.mock('@/app/t/[tenantSlug]/(app)/erp/_shared/ErpStandingBanner', () => ({ ErpStandingBanner: () => null }));

import CrmLayout from '@/app/t/[tenantSlug]/(app)/crm/layout';
import ErpLayout from '@/app/t/[tenantSlug]/(app)/erp/layout';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';

const params = Promise.resolve({ tenantSlug: 'acme' });

function show(children: React.ReactNode, readOnlyModules?: TenantContextValue['readOnlyModules']) {
    return render(
        <TenantProvider
            value={{
                userId: 'u-ana',
                tenantId: 't-1',
                tenantSlug: 'acme',
                tenantName: 'Acme',
                role: 'OWNER',
                membershipRole: 'OWNER',
                permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                appPermissions: getPermissionsForRole('OWNER'),
                modules: { processCanvas: false, crm: true, erp: true },
                readOnlyModules,
            }}
        >
            <main>{children}</main>
        </TenantProvider>,
    );
}

const LAYOUTS = [
    ['CRM', CrmLayout],
    ['ERP', ErpLayout],
] as const;

it.each(LAYOUTS)('%s says that it can be read and not changed, and who sees to it', async (module, Layout) => {
    mockLocale = 'en';
    const { container } = show(await Layout({ children: <h1>A page</h1>, params }), [module]);
    const said = await screen.findByTestId('module-read-only');
    expect(said).toHaveTextContent(new RegExp(`^${module} can be read but not changed for now: .*Nothing is lost\\. .*Modules and plans\\.$`));
    expect(screen.getByRole('heading', { level: 1, name: 'A page' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
});

it.each(LAYOUTS)('%s says it in Bulgarian, and nothing of it while only another module may be read', async (module, Layout) => {
    mockLocale = 'bg';
    const first = show(await Layout({ children: <h1>A page</h1>, params }), [module]);
    expect(await screen.findByTestId('module-read-only')).toHaveTextContent(new RegExp(`^Засега ${module} може да се чете, но не и да се променя`));
    first.unmount();
    show(await Layout({ children: <h1>A page</h1>, params }), [module === 'CRM' ? 'ERP' : 'CRM']);
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByTestId('module-read-only')).toBeNull();
});
