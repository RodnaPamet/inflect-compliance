/**
 * The CRM accounts list keeps its filters and open record in the URL
 * (Inflect Business P01.3), so the module switcher's remembered location
 * (`module-switcher.test.tsx`) brings the person back to the same filtered
 * list with the same account open after a visit to another module.
 */
import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

const mockReplace = jest.fn();
let mockSearch = '';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: mockReplace, refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/accounts',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    const href = (path: string) => `/t/acme${path.startsWith('/') ? path : `/${path}`}`;
    return { useTenantHref: () => href, useTenantApiUrl: () => (p: string) => `/api/t/acme${p}` };
});

import { AccountsClient } from '@/app/t/[tenantSlug]/(app)/crm/accounts/AccountsClient';
import { CRM_PREVIEW_ACCOUNTS } from '@/app-layer/usecases/crm/preview-fixtures';

function at(search: string) {
    mockSearch = search;
    window.history.replaceState({}, '', `/t/acme/crm/accounts${search ? `?${search}` : ''}`);
}

function tableNames(): string[] {
    const table = screen.getByTestId('crm-accounts-table');
    return CRM_PREVIEW_ACCOUNTS.map((a) => a.name).filter((name) => within(table).queryByText(name) !== null);
}

beforeEach(() => {
    mockReplace.mockReset();
    at('');
});

describe('the CRM accounts list', () => {
    it('lists every synthetic account with no filter', () => {
        render(<AccountsClient accounts={[...CRM_PREVIEW_ACCOUNTS]} />);
        expect(tableNames()).toHaveLength(CRM_PREVIEW_ACCOUNTS.length);
    });

    it('applies the status filter from the URL', () => {
        at('status=DORMANT');
        render(<AccountsClient accounts={[...CRM_PREVIEW_ACCOUNTS]} />);
        const dormant = CRM_PREVIEW_ACCOUNTS.filter((a) => a.status === 'DORMANT').map((a) => a.name);
        expect(dormant.length).toBeGreaterThan(0);
        expect(tableNames().sort()).toEqual([...dormant].sort());
    });

    it('returns to the same filtered list with the same account open', () => {
        const open = CRM_PREVIEW_ACCOUNTS.find((a) => a.status === 'ACTIVE' && a.segment === 'ENTERPRISE')!;
        at(`status=ACTIVE&segment=ENTERPRISE&account=${open.id}`);
        render(<AccountsClient accounts={[...CRM_PREVIEW_ACCOUNTS]} />);
        const expected = CRM_PREVIEW_ACCOUNTS.filter((a) => a.status === 'ACTIVE' && a.segment === 'ENTERPRISE').map((a) => a.name);
        expect(tableNames().sort()).toEqual([...expected].sort());
        expect(screen.getByTestId('crm-account-detail')).toBeInTheDocument();
        expect(screen.getAllByText(open.name).length).toBeGreaterThan(1);
    });

    it('opening an account keeps the filters beside it in the URL', () => {
        at('status=ACTIVE');
        render(<AccountsClient accounts={[...CRM_PREVIEW_ACCOUNTS]} />);
        const target = CRM_PREVIEW_ACCOUNTS.find((a) => a.status === 'ACTIVE')!;
        fireEvent.click(within(screen.getByTestId('crm-accounts-table')).getByText(target.name));
        expect(mockReplace).toHaveBeenCalledWith(`/t/acme/crm/accounts?status=ACTIVE&account=${target.id}`, { scroll: false });
    });

    it('ignores an account id that is not in the list', () => {
        at('account=not-an-account');
        render(<AccountsClient accounts={[...CRM_PREVIEW_ACCOUNTS]} />);
        expect(screen.queryByTestId('crm-account-detail')).not.toBeInTheDocument();
    });
});
