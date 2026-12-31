/**
 * The module switcher and a module's rail (Inflect Business P01.2).
 *
 * The switcher lists the workspace's own product and only the modules the
 * workspace holds; a workspace holding none sees its sidebar exactly as
 * before. Inside a held module the sidebar shows that module's rail in place
 * of the product's sections. A remembered location brings the person back to
 * the same filtered list, and a module the workspace no longer holds leaves
 * nothing behind. A switch is an ordinary link, so a page guarding unsaved
 * work prompts before it.
 *
 * Navigation is never the gate: the server's refusals are held by
 * `tests/unit/module-gate.test.ts` and `edition-route-walk.test.ts`.
 */
import * as React from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

let mockPathname = '/t/acme/dashboard';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
    useSelectedLayoutSegment: () => null,
    useSelectedLayoutSegments: () => [],
    usePathname: () => mockPathname,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
}));
jest.mock('next-intl', () => ({
    useTranslations: (ns?: string) => (key: string) => (ns ? `${ns}.${key}` : key),
    useLocale: () => 'en',
}));
jest.mock('next-auth/react', () => ({ signOut: () => Promise.resolve() }));
// The real Link renders an anchor and prefetches; its props are recorded so
// the prefetch each row asks for can be read (as in nav-item-prefetch).
const mockLinkProps: Array<{ href: string; prefetch: unknown }> = [];
jest.mock('next/link', () => ({
    __esModule: true,
    default: ({ children, prefetch, href, replace: _r, scroll: _s, ...props }: { children: React.ReactNode; prefetch?: unknown; href: string } & Record<string, unknown>) => {
        mockLinkProps.push({ href, prefetch });
        return <a href={href} {...props}>{children}</a>;
    },
}));
jest.mock('@/components/theme/ThemeProvider', () => ({
    useTheme: () => ({ theme: 'dark', setTheme: jest.fn(), toggle: jest.fn() }),
}));

import { SidebarContent } from '@/components/layout/SidebarNav';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { useUnsavedNavigationGuard } from '@/lib/hooks';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';
import { pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';
import { moduleLocationKey } from '@/lib/modules/navigation';
import { recentsStorageKey } from '@/lib/palette/recents';

import { makeRequestContext } from '../helpers/make-context';

type Held = { crm?: boolean; erp?: boolean; pm?: boolean };

function tenant(modules: Held, edition?: TenantContextValue['edition'], appPermissions = getPermissionsForRole('OWNER')): TenantContextValue {
    return {
        userId: 'user-1',
        tenantId: 'tenant-1',
        tenantSlug: 'acme',
        tenantName: 'Acme',
        role: 'OWNER',
        membershipRole: 'OWNER',
        permissions: makeRequestContext('OWNER').permissions,
        appPermissions,
        modules: { processCanvas: true, ...modules },
        ...(edition === undefined ? {} : { edition }),
    };
}

function Guard({ dirty }: { dirty: boolean }) {
    useUnsavedNavigationGuard(dirty, 'Leave and lose them?');
    return null;
}

function mount(modules: Held, opts: { edition?: TenantContextValue['edition']; dirty?: boolean; appPermissions?: TenantContextValue['appPermissions'] } = {}) {
    return render(
        <KeyboardShortcutProvider>
            <TenantProvider value={tenant(modules, opts.edition, opts.appPermissions)}>
                <Guard dirty={opts.dirty ?? false} />
                <SidebarContent user={{ name: 'Ada' }} onLogout={() => {}} />
            </TenantProvider>
        </KeyboardShortcutProvider>,
    );
}

function switcherLinks(): string[] {
    const list = screen.queryByTestId('module-switcher');
    if (!list) return [];
    return Array.from(list.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
}

function allLinks(container: HTMLElement): string[] {
    return Array.from(container.querySelectorAll('a[href^="/t/acme/"]')).map((a) => a.getAttribute('href') ?? '');
}

// The sidebar loads the switcher and the rail through `next/dynamic`, only for
// a workspace that holds a module, so the first mount that draws them resolves
// a tick later. Load it once here; every test below then reads what it draws.
beforeAll(async () => {
    mount({ crm: true });
    await screen.findByTestId('module-switcher');
    cleanup();
});

beforeEach(() => {
    mockPathname = '/t/acme/dashboard';
    window.sessionStorage.clear();
    window.localStorage.clear();
});
afterEach(() => cleanup());

describe('the switcher lists only what the workspace holds', () => {
    it('draws nothing, and changes nothing, for a workspace holding no module', () => {
        const { container: before } = mount({});
        const plain = allLinks(before);
        expect(screen.queryByTestId('module-switcher')).toBeNull();
        expect(plain.some((h) => /\/(crm|erp)(\/|$)/.test(h))).toBe(false);
        cleanup();
        // The same workspace with both answers explicitly false is the same sidebar.
        const { container: after } = mount({ crm: false, erp: false });
        expect(allLinks(after)).toEqual(plain);
    });

    it('lists the own product and CRM, never ERP, for a workspace holding CRM only', () => {
        mount({ crm: true });
        expect(switcherLinks()).toEqual(['/t/acme/dashboard', '/t/acme/crm']);
        expect(screen.getByTestId('module-switcher').textContent).toContain('modules.names.CRM');
        expect(screen.getByTestId('module-switcher').textContent).not.toContain('modules.names.ERP');
    });

    it('lists both modules for a workspace holding both', () => {
        mount({ crm: true, erp: true });
        expect(switcherLinks()).toEqual(['/t/acme/dashboard', '/t/acme/crm', '/t/acme/erp']);
    });

    it('names the own product by the workspace edition', () => {
        mount({ erp: true }, { edition: 'AUDIT' });
        const text = screen.getByTestId('module-switcher').textContent ?? '';
        expect(text).not.toContain('modules.names.GRC');
        expect(switcherLinks()).toEqual(['/t/acme/dashboard', '/t/acme/erp']);
    });

    it('never prefetches a module page, from the switcher or the rail', () => {
        mockLinkProps.length = 0;
        mount({ crm: true, erp: true });
        const moduleRows = mockLinkProps.filter((p) => /\/(crm|erp)(\/|$)/.test(p.href));
        // Every render is recorded, so a row appears once per render.
        expect([...new Set(moduleRows.map((p) => p.href))].sort()).toEqual(['/t/acme/crm', '/t/acme/erp']);
        expect(moduleRows.every((p) => p.prefetch === false)).toBe(true);
        cleanup();
        mockLinkProps.length = 0;
        mockPathname = '/t/acme/crm';
        mount({ crm: true });
        const rail = mockLinkProps.filter((p) => /\/crm(\/|$)/.test(p.href));
        expect(new Set(rail.map((p) => p.href))).toEqual(
            new Set(['/t/acme/crm', '/t/acme/crm/leads', '/t/acme/crm/accounts', '/t/acme/crm/deals', '/t/acme/crm/orders', '/t/acme/crm/search', '/t/acme/crm/tasks', '/t/acme/crm/inbox', '/t/acme/crm/bookings', '/t/acme/crm/reports']),
        );
        expect(rail.filter((p) => p.prefetch !== false)).toEqual([]);
    });

    it('nor, inside a module, the product it stands beside: its dashboard costs more than the page being read', () => {
        const compliance = () => mockLinkProps.filter((p) => p.href === '/t/acme/dashboard').map((p) => p.prefetch);
        mockLinkProps.length = 0;
        mockPathname = '/t/acme/crm';
        mount({ crm: true });
        expect(new Set(compliance())).toEqual(new Set([false]));
        cleanup();
        mockLinkProps.length = 0;
        mockPathname = '/t/acme/risks';
        mount({ crm: true });
        expect(compliance()).not.toContain(false);
    });
});

describe('inside a module, the rail replaces the product sections', () => {
    it('shows the CRM rail on a CRM page of a workspace holding CRM', () => {
        mockPathname = '/t/acme/crm/accounts';
        const { container } = mount({ crm: true });
        const links = allLinks(container);
        expect(links).toEqual(expect.arrayContaining(['/t/acme/crm', '/t/acme/crm/leads', '/t/acme/crm/accounts', '/t/acme/crm/search']));
        // The product's sections are gone: the only other links are the
        // switcher's way back to the product and the workspace settings link
        // below the sections, which every module shares.
        expect(links.filter((h) => !/\/(crm|erp)(\/|$)/.test(h))).toEqual(['/t/acme/dashboard', '/t/acme/admin']);
        const active = container.querySelector('a[href="/t/acme/crm/accounts"][aria-current="page"]');
        expect(active).not.toBeNull();
    });

    it('lists PM for a workspace holding it, and marks it current inside the module', () => {
        // The held flags are read for every root of the registry: the switcher
        // once read only CRM and ERP, and a PM workspace drew no switcher.
        mockPathname = '/t/acme/pm';
        const { container } = mount({ pm: true }, { appPermissions: { ...getPermissionsForRole('OWNER'), ...pmPermissionsForRole('MEMBER') } });
        expect(switcherLinks()).toEqual(['/t/acme/dashboard', '/t/acme/pm']);
        expect(container.querySelector('[data-testid="module-switcher"] a[href="/t/acme/pm"][aria-current="page"]')).not.toBeNull();
        // The switcher's link, then the rail: the home, (A3) Work items and
        // Projects and (A5) Views, each behind its key, which a module MEMBER holds.
        expect(allLinks(container).filter((h) => h.startsWith('/t/acme/pm'))).toEqual(['/t/acme/pm', '/t/acme/pm', '/t/acme/pm/inbox', '/t/acme/pm/time', '/t/acme/pm/work-items', '/t/acme/pm/projects', '/t/acme/pm/roadmap', '/t/acme/pm/analytics', '/t/acme/pm/workload', '/t/acme/pm/pages', '/t/acme/pm/checklists', '/t/acme/pm/automations', '/t/acme/pm/cycles', '/t/acme/pm/views', '/t/acme/pm/intake', '/t/acme/pm/forms', '/t/acme/pm/search']);
    });

    it('leaves out a rail entry whose key the person does not hold', () => {
        // An inflect OWNER's own set holds no module key: the role in the module does.
        mockPathname = '/t/acme/pm';
        const { container } = mount({ pm: true });
        expect(switcherLinks()).toEqual(['/t/acme/dashboard', '/t/acme/pm']);
        // Only the switcher's link: the rail's home entry needs pm.view.
        expect(allLinks(container).filter((h) => h.startsWith('/t/acme/pm'))).toEqual(['/t/acme/pm']);
    });

    it('shows Purchasing in the ERP rail only to a person who may read stock and purchasing', () => {
        mockPathname = '/t/acme/erp';
        const mine = getPermissionsForRole('OWNER');
        const hrefs = (view: boolean) => {
            const { container } = mount({ erp: true }, { appPermissions: { ...mine, erp_inventory: { ...mine.erp_inventory, view } } });
            return allLinks(container);
        };
        expect(hrefs(true)).toContain('/t/acme/erp/purchasing');
        cleanup();
        expect(hrefs(false)).not.toContain('/t/acme/erp/purchasing');
    });

    it('keeps the product sections on a module path the workspace does not hold', () => {
        mockPathname = '/t/acme/erp/ledger';
        const { container } = mount({ crm: true });
        const links = allLinks(container);
        expect(links).not.toContain('/t/acme/erp/ledger');
        expect(links).toEqual(expect.arrayContaining(['/t/acme/controls', '/t/acme/risks']));
    });
});

describe('a module remembers where the person left it', () => {
    it('opens CRM at the remembered filtered list', async () => {
        window.sessionStorage.setItem(
            moduleLocationKey('acme', 'user-1', 'CRM'),
            '/t/acme/crm/accounts?status=CUSTOMER&q=bakery',
        );
        mount({ crm: true });
        await waitFor(() =>
            expect(switcherLinks()).toEqual(['/t/acme/dashboard', '/t/acme/crm/accounts?status=CUSTOMER&q=bakery']),
        );
    });

    it('ignores a remembered location of another person or another workspace', async () => {
        window.sessionStorage.setItem(moduleLocationKey('acme', 'user-2', 'CRM'), '/t/acme/crm/accounts?status=INACTIVE');
        window.sessionStorage.setItem(moduleLocationKey('acme', 'user-1', 'CRM'), '/t/beta/crm/accounts');
        mount({ crm: true });
        await waitFor(() => expect(switcherLinks()).toEqual(['/t/acme/dashboard', '/t/acme/crm']));
    });

    it('forgets everything kept for a module the workspace no longer holds', async () => {
        window.sessionStorage.setItem(moduleLocationKey('acme', 'user-1', 'ERP'), '/t/acme/erp/ledger?currency=EUR');
        const recents = {
            version: 1,
            items: [
                { type: 'control', id: 'c1', title: 'Access control', href: '/t/acme/controls/c1', iconKey: 'shield-check', lastVisitedAt: 2 },
                { type: 'control', id: 'erp', title: 'Trial balance', href: '/t/acme/erp/ledger', iconKey: 'shield-check', lastVisitedAt: 1 },
            ],
        };
        window.localStorage.setItem(recentsStorageKey('acme', 'user-1'), JSON.stringify(recents));
        mount({ crm: true });
        await waitFor(() => expect(window.sessionStorage.getItem(moduleLocationKey('acme', 'user-1', 'ERP'))).toBeNull());
        const kept = JSON.parse(window.localStorage.getItem(recentsStorageKey('acme', 'user-1')) ?? '{}');
        expect(JSON.stringify(kept)).not.toContain('/erp/');
        expect(JSON.stringify(kept)).toContain('/t/acme/controls/c1');
    });
});

describe('a switch is an ordinary link, so unsaved work is guarded', () => {
    const confirmSpy = jest.spyOn(window, 'confirm');
    afterEach(() => confirmSpy.mockReset());

    function click(el: Element): boolean {
        const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
        el.dispatchEvent(ev);
        return !ev.defaultPrevented;
    }

    it('asks before switching away from a page with unsaved work, and stays when declined', () => {
        confirmSpy.mockReturnValue(false);
        mount({ crm: true }, { dirty: true });
        const crm = screen.getByTestId('module-switcher').querySelector('a[href="/t/acme/crm"]')!;
        expect(click(crm)).toBe(false);
        expect(confirmSpy).toHaveBeenCalledWith('Leave and lose them?');
    });

    it('does not ask when nothing is unsaved', () => {
        mount({ crm: true }, { dirty: false });
        const crm = screen.getByTestId('module-switcher').querySelector('a[href="/t/acme/crm"]')!;
        click(crm);
        expect(confirmSpy).not.toHaveBeenCalled();
    });
});
