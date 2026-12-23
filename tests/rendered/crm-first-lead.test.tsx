/**
 * The CRM home's first-lead offer (Inflect Business P12.3c): a workspace with
 * nothing in CRM yet is offered a first lead and the import, each only to a
 * person who may do it; a workspace with records sees no offer.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({ tenantSlug: 'acme' }),
}));

import { CrmOverview } from '@/app/t/[tenantSlug]/(app)/crm/CrmOverview';
import type { CrmOverview as CrmOverviewData } from '@/app-layer/usecases/crm/overview';
import en from '../../messages/en.json';

const overviewText = en.modules.crm.overview;

function overview(accounts: number, openLeads: number): CrmOverviewData {
    return {
        accounts: { PROSPECT: accounts, CUSTOMER: 0, INACTIVE: 0, total: accounts } as CrmOverviewData['accounts'],
        leads: { open: openLeads, mine: 0, unassigned: null },
    };
}

const flags = { managesTeam: false, reviewsFinance: false, readsMarketing: false, fulfils: false };

it('an empty CRM offers a first lead and the import to who may do each', () => {
    render(<CrmOverview overview={overview(0, 0)} {...flags} mayCreateLeads mayImport />);
    expect(screen.getByText(overviewText.firstTitle)).toBeInTheDocument();
    expect(screen.getByText(overviewText.firstBody)).toBeInTheDocument();
    expect(document.getElementById('crm-first-lead')).toHaveAttribute('href', '/t/acme/crm/leads?new=1');
    expect(document.getElementById('crm-first-import')).toHaveAttribute('href', '/t/acme/crm/imports');
});

it('a seller who may not import is offered only the lead', () => {
    render(<CrmOverview overview={overview(0, 0)} {...flags} mayCreateLeads mayImport={false} />);
    expect(document.getElementById('crm-first-lead')).not.toBeNull();
    expect(document.getElementById('crm-first-import')).toBeNull();
});

it('a reader is told how leads arrive, with nothing to click', () => {
    render(<CrmOverview overview={overview(0, 0)} {...flags} mayCreateLeads={false} mayImport={false} />);
    expect(screen.getByText(overviewText.firstBodyView)).toBeInTheDocument();
    expect(document.getElementById('crm-first-lead')).toBeNull();
    expect(document.getElementById('crm-first-import')).toBeNull();
});

it('a CRM with an account or an open lead shows no offer', () => {
    const { rerender } = render(<CrmOverview overview={overview(1, 0)} {...flags} mayCreateLeads mayImport />);
    expect(document.getElementById('crm-first-steps')).toBeNull();
    rerender(<CrmOverview overview={overview(0, 2)} {...flags} mayCreateLeads mayImport />);
    expect(document.getElementById('crm-first-steps')).toBeNull();
});
