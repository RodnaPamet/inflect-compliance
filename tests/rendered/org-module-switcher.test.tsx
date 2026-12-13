/** @jest-environment jsdom */

/**
 * The organization sidebar's header is its module switcher (Inflect Business
 * P01.4): an organization holding CRM or ERP gets a menu of its own product
 * and each module it holds, each module opening its organization page. One
 * holding none sees its name and nothing to open. The workspace list it used
 * to carry is the top bar's alone.
 *
 * Uses the repo-wide next-intl mock, which resolves keys against the real
 * English catalogue.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

const mockPath = { current: '/org/globex' };
jest.mock('next/navigation', () => ({
    usePathname: () => mockPath.current,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));

const mockOrg: { edition: string; modules?: { crm?: boolean; erp?: boolean } } = { edition: 'COMPLIANCE' };
jest.mock('@/lib/org-context-provider', () => ({
    useOrgContext: () => ({
        orgName: 'Globex Org',
        orgSlug: 'globex',
        role: 'ORG_OWNER',
        edition: mockOrg.edition,
        modules: mockOrg.modules,
        permissions: { canDrillDown: true, canManageMembers: true },
    }),
    useOrgHref: () => (p: string) => `/org/globex${p}`,
    useOrgPermissions: () => ({ canDrillDown: true, canManageMembers: true }),
}));

import { OrgSidebarContent } from '@/components/layout/OrgSidebarNav';
import { OrgModuleSwitcher } from '@/components/modules/OrgModuleSwitcher';

beforeEach(() => {
    mockPath.current = '/org/globex';
    mockOrg.edition = 'COMPLIANCE';
    mockOrg.modules = undefined;
});

async function open() {
    render(<OrgModuleSwitcher />);
    await act(async () => {
        fireEvent.click(screen.getByTestId('org-module-switcher-trigger'));
    });
    return screen.findByTestId('org-module-switcher-product');
}

it('an organization holding no module shows its identity and offers no menu', () => {
    mockOrg.modules = { crm: false, erp: false };
    render(<OrgModuleSwitcher />);
    expect(screen.getByTestId('org-module-switcher-identity')).toHaveTextContent('Globex Org');
    expect(screen.getByTestId('org-switcher-avatar-initials')).toHaveTextContent('GO');
    expect(screen.queryByTestId('org-module-switcher-trigger')).toBeNull();
});

it('lists the product and only the modules the organization holds, each to its organization page', async () => {
    mockOrg.modules = { crm: true, erp: false };
    const product = await open();
    expect(product).toHaveAttribute('href', '/org/globex');
    expect(product).toHaveTextContent('Compliance');
    expect(screen.getByTestId('org-module-switcher-crm')).toHaveAttribute('href', '/org/globex/crm');
    expect(screen.queryByTestId('org-module-switcher-erp')).toBeNull();
    // No workspace is listed here any more.
    expect(screen.queryByText(/workspace/i)).toBeNull();
});

it('names the module in force and marks its row', async () => {
    mockOrg.modules = { crm: true, erp: true };
    mockPath.current = '/org/globex/erp';
    render(<OrgModuleSwitcher />);
    expect(screen.getByTestId('org-module-switcher-tagline')).toHaveTextContent('ERP');
    await act(async () => {
        fireEvent.click(screen.getByTestId('org-module-switcher-trigger'));
    });
    const erp = await screen.findByTestId('org-module-switcher-erp');
    expect(erp.className).toContain('bg-bg-subtle');
    expect(screen.getByTestId('org-module-switcher-product').className).not.toContain('bg-bg-subtle');
});

it('a module page the organization does not hold leaves the portfolio in force', () => {
    mockOrg.modules = { crm: true };
    mockPath.current = '/org/globex/erp';
    render(<OrgModuleSwitcher />);
    expect(screen.getByTestId('org-module-switcher-tagline')).toHaveTextContent('Portfolio');
});

it('an audit firm\'s own product row carries its brand', async () => {
    mockOrg.edition = 'AUDIT';
    mockOrg.modules = { erp: true };
    const product = await open();
    expect(product).toHaveTextContent('Infleqt Audit');
});

it('the trigger names the organization for assistive technology', () => {
    mockOrg.modules = { crm: true };
    render(<OrgModuleSwitcher />);
    expect(screen.getByTestId('org-module-switcher-trigger')).toHaveAttribute('aria-label', 'Switch module in Globex Org');
});

describe('the organization sidebar on a module page', () => {
    it('is that module\'s: its workspaces, and none of the product\'s sections', () => {
        mockOrg.modules = { crm: true };
        mockPath.current = '/org/globex/crm';
        render(<OrgSidebarContent user={{ name: 'Ada' }} onLogout={() => {}} />);
        const nav = screen.getByRole('navigation');
        const links = Array.from(nav.querySelectorAll('a')).map((a) => a.getAttribute('href'));
        expect(links).toEqual(['/org/globex/crm']);
        expect(nav).toHaveTextContent('Workspaces');
    });

    it('keeps the product\'s sections on a module page the organization does not hold', () => {
        mockOrg.modules = { crm: true };
        mockPath.current = '/org/globex/erp';
        render(<OrgSidebarContent user={{ name: 'Ada' }} onLogout={() => {}} />);
        const links = Array.from(screen.getByRole('navigation').querySelectorAll('a')).map((a) => a.getAttribute('href'));
        expect(links).toContain('/org/globex/tenants');
        expect(links).not.toContain('/org/globex/erp');
    });
});
