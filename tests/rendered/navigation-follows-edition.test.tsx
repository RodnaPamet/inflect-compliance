/**
 * Navigation follows the workspace's product edition (Infleqt Audit 0c).
 *
 * In an audit-edition workspace the side menu and the command palette offer
 * only pages the edition lists; in any other workspace they are unchanged.
 * Navigation is never the gate: `tests/unit/product-edition-gate.test.ts` and
 * `tests/integration/org-product-edition.test.ts` hold the server's refusals.
 */
import * as React from 'react';
import { render, renderHook } from '@testing-library/react';

let pathname = '/t/acme/dashboard';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
    useSelectedLayoutSegment: () => null,
    useSelectedLayoutSegments: () => [],
    usePathname: () => pathname,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
}));
jest.mock('next-intl', () => ({
    useTranslations: () => (key: string) => key,
    useLocale: () => 'en',
}));
jest.mock('next-auth/react', () => ({ signOut: () => Promise.resolve() }));
jest.mock('@/components/theme/ThemeProvider', () => ({
    useTheme: () => ({ theme: 'dark', setTheme: jest.fn(), toggle: jest.fn() }),
}));

import { SidebarContent } from '@/components/layout/SidebarNav';
import { usePaletteCommands } from '@/components/command-palette/use-palette-commands';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';
import { editionAdmitsTenantPath } from '@/lib/edition/edition';

import { makeRequestContext } from '../helpers/make-context';

function tenant(edition: TenantContextValue['edition']): TenantContextValue {
    return {
        userId: 'user-1',
        tenantId: 'tenant-1',
        tenantSlug: 'acme',
        tenantName: 'Acme',
        role: 'OWNER',
        membershipRole: 'OWNER',
        permissions: makeRequestContext('OWNER').permissions,
        appPermissions: getPermissionsForRole('OWNER'),
        modules: { processCanvas: true },
        ...(edition === undefined ? {} : { edition }),
    };
}

function wrap(edition: TenantContextValue['edition']) {
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return (
            <KeyboardShortcutProvider>
                <TenantProvider value={tenant(edition)}>{children}</TenantProvider>
            </KeyboardShortcutProvider>
        );
    };
}

/** The workspace pages the side menu links to, as paths. */
function sidebarLinks(edition: TenantContextValue['edition']): string[] {
    const Wrapper = wrap(edition);
    const { container, unmount } = render(
        <Wrapper>
            <SidebarContent user={{ name: 'Ada' }} onLogout={() => {}} />
        </Wrapper>,
    );
    const hrefs = Array.from(container.querySelectorAll('a[href^="/t/acme/"]')).map((a) => a.getAttribute('href') ?? '');
    unmount();
    return hrefs;
}

function paletteHrefs(edition: TenantContextValue['edition']): string[] {
    const { result } = renderHook(() => usePaletteCommands('acme'), { wrapper: wrap(edition) });
    return result.current.flatMap((c) => (c.href === undefined ? [] : [c.href]));
}

describe('the side menu', () => {
    it('offers only the edition\'s pages in an audit workspace', () => {
        const links = sidebarLinks('AUDIT');
        expect(links).toEqual(expect.arrayContaining(['/t/acme/dashboard', '/t/acme/audits', '/t/acme/controls', '/t/acme/risks']));
        expect(links.filter((href) => !editionAdmitsTenantPath('AUDIT', href.split(/[?#]/)[0]))).toEqual([]);
        for (const hidden of ['/t/acme/assets', '/t/acme/vendors', '/t/acme/policies', '/t/acme/agents', '/t/acme/processes']) {
            expect(links).not.toContain(hidden);
        }
    });

    it('is unchanged in a workspace with no edition, and with COMPLIANCE', () => {
        const whole = sidebarLinks(undefined);
        expect(whole).toEqual(expect.arrayContaining(['/t/acme/assets', '/t/acme/vendors', '/t/acme/policies', '/t/acme/agents']));
        expect(sidebarLinks('COMPLIANCE')).toEqual(whole);
    });

    it('offers fewer pages in an audit workspace, and two of its own: the inventory register and profitability', () => {
        const whole = sidebarLinks(undefined);
        const audit = sidebarLinks('AUDIT');
        expect(audit.length).toBeGreaterThan(0);
        expect(audit.length).toBeLessThan(whole.length);
        // Infleqt Audit 7a and 8a: entries of the audit edition alone, after the audits they belong to.
        expect(audit.filter((href) => !whole.includes(href))).toEqual(['/t/acme/audits/inventory', '/t/acme/audits/profitability']);
        expect(audit.slice(audit.indexOf('/t/acme/audits') + 1, audit.indexOf('/t/acme/audits') + 3)).toEqual(['/t/acme/audits/inventory', '/t/acme/audits/profitability']);
    });

    it('marks the inventory page as the inventory’s and not the audits’', () => {
        const Wrapper = wrap('AUDIT');
        const marked = () => {
            const { container, unmount } = render(<Wrapper><SidebarContent user={{ name: 'Ada' }} onLogout={() => {}} /></Wrapper>);
            const found = Array.from(container.querySelectorAll('a[aria-current="page"]')).map((a) => a.getAttribute('href'));
            unmount();
            return found;
        };
        pathname = '/t/acme/audits/inventory';
        expect(marked()).toEqual(['/t/acme/audits/inventory']);
        pathname = '/t/acme/audits/datasets';
        expect(marked()).toEqual(['/t/acme/audits']);
        pathname = '/t/acme/dashboard';
    });

    it('offers it to nobody who may not see audits', () => {
        const value = tenant('AUDIT');
        value.appPermissions = { ...value.appPermissions, audits: { ...value.appPermissions.audits, view: false } };
        const { container, unmount } = render(<KeyboardShortcutProvider><TenantProvider value={value}><SidebarContent user={{ name: 'Ada' }} onLogout={() => {}} /></TenantProvider></KeyboardShortcutProvider>);
        expect(container.querySelector('a[href="/t/acme/audits/inventory"]')).toBeNull();
        unmount();
    });
});

describe('the command palette', () => {
    it('offers no command to a page outside the edition in an audit workspace', () => {
        const hrefs = paletteHrefs('AUDIT');
        expect(hrefs).toEqual(expect.arrayContaining(['/t/acme/dashboard', '/t/acme/controls']));
        expect(hrefs.filter((href) => !editionAdmitsTenantPath('AUDIT', href.split(/[?#]/)[0]))).toEqual([]);
        expect(hrefs).not.toContain('/t/acme/vendors');
        expect(hrefs).not.toContain('/t/acme/agents');
    });

    it('is unchanged in a workspace with no edition, and outside a workspace', () => {
        const whole = paletteHrefs(undefined);
        expect(whole).toEqual(expect.arrayContaining(['/t/acme/vendors', '/t/acme/policies', '/t/acme/agents']));
        const { result } = renderHook(() => usePaletteCommands('acme'));
        expect(result.current.flatMap((c) => (c.href === undefined ? [] : [c.href]))).toEqual(whole);
    });
});

describe('the side menu names the product the workspace runs (0d)', () => {
    function renderSidebar(edition: TenantContextValue['edition']) {
        const Wrapper = wrap(edition);
        return render(
            <Wrapper>
                <SidebarContent user={{ name: 'Ada' }} onLogout={() => {}} />
            </Wrapper>,
        );
    }

    it('an audit-edition workspace shows Infleqt Audit and its mark', () => {
        const { container, getAllByText, unmount } = renderSidebar('AUDIT');
        expect(getAllByText('Infleqt Audit').length).toBeGreaterThan(0);
        expect(container.querySelector('[data-testid="infleqt-audit-mark"]')).not.toBeNull();
        expect(container.textContent).not.toContain('IC');
        unmount();
    });

    it('every other workspace keeps its name and mark', () => {
        for (const edition of ['COMPLIANCE', undefined] as const) {
            const { container, queryByText, unmount } = renderSidebar(edition);
            expect(queryByText('Infleqt Audit')).toBeNull();
            expect(container.querySelector('[data-testid="infleqt-audit-mark"]')).toBeNull();
            unmount();
        }
    });
});
