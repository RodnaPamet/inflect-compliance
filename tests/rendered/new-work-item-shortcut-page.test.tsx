/**
 * `/tenants/new-work-item` (Islestone module 8.5): where the app's "New work item" shortcut leads.
 *
 *   none of the person's workspaces holds the PM module  → the ordinary front door, no word of a module;
 *   one                                                  → My Work there, the dialog open;
 *   more                                                 → which one, in both languages, accessible.
 */
import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';

class RedirectSignal extends Error {
    constructor(readonly to: string) {
        super(`NEXT_REDIRECT ${to}`);
    }
}
jest.mock('next/navigation', () => ({
    redirect: (to: string) => {
        throw new RedirectSignal(to);
    },
}));

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl/server', () => ({
    getTranslations: async (ns: string) => (key: string) => (jest.requireActual(`../../messages/${mockLocale}.json`) as Record<string, Record<string, string>>)[ns][key],
}));

const authMock = jest.fn();
jest.mock('@/auth', () => ({ auth: () => authMock() }));

const destinations = jest.fn();
jest.mock('@/lib/auth/sign-in-destinations', () => ({ readSignInDestinations: (...a: unknown[]) => destinations(...a) }));

const access = jest.fn();
jest.mock('@/lib/server/module-grants.server', () => ({ readModuleAccessByTenantIds: (ids: string[]) => access(ids) }));

import NewWorkItemPage from '@/app/tenants/new-work-item/page';

const workspace = (id: string, name: string, role = 'EDITOR') => ({ id, slug: id, name, role });

/** The workspaces the person is in, and which of them hold the module in full or only to read. */
function world(workspaces: ReturnType<typeof workspace>[], full: string[], readOnly: string[] = []) {
    destinations.mockResolvedValue({ workspaces, organizations: [] });
    access.mockImplementation(async (ids: string[]) => new Map(ids.map((id) => [id, { full: full.includes(id) ? ['PM'] : ['CRM'], readOnly: readOnly.includes(id) ? ['PM'] : [] }])));
}

async function redirectOf(): Promise<string> {
    try {
        await NewWorkItemPage();
    } catch (e) {
        if (e instanceof RedirectSignal) return e.to;
        throw e;
    }
    throw new Error('expected a redirect');
}

beforeEach(() => {
    mockLocale = 'en';
    authMock.mockReset().mockResolvedValue({ user: { id: 'u-1', ssoTenantId: 't-sso', entraGateDeniedTenantIds: ['t-no'] } });
    destinations.mockReset();
    access.mockReset();
});

describe('the "New work item" shortcut', () => {
    it('opens the dialog in the one workspace that holds the module, whatever else the person is in', async () => {
        world([workspace('acme', 'Acme'), workspace('beta', 'Beta')], ['beta']);
        expect(await redirectOf()).toBe('/t/beta/pm?create=1');
        // The session's own limits (single sign-on, the Entra gate) stand here as in the picker.
        expect(destinations).toHaveBeenCalledWith('u-1', 't-sso', ['t-no']);
    });

    it('leads a person without the module to the ordinary front door', async () => {
        world([workspace('acme', 'Acme'), workspace('beta', 'Beta')], [], ['beta']);
        expect(await redirectOf()).toBe('/tenants');
        world([], []);
        expect(await redirectOf()).toBe('/tenants');
    });

    it("does not count a workspace where the person is an External auditor or a Client, whose screens are their own", async () => {
        world([workspace('acme', 'Acme', 'EXTERNAL_AUDITOR'), workspace('beta', 'Beta', 'CLIENT'), workspace('gamma', 'Gamma', 'READER')], ['acme', 'beta', 'gamma']);
        expect(await redirectOf()).toBe('/t/gamma/pm?create=1');
    });

    it('asks somebody without a session to sign in', async () => {
        authMock.mockResolvedValue(null);
        expect(await redirectOf()).toBe('/login');
        expect(destinations).not.toHaveBeenCalled();
    });

    it.each([
        ['en', 'Where should the new work item go?'],
        ['bg', 'Къде да отиде новият работен елемент?'],
    ] as const)('asks which workspace when there are several (%s)', async (locale, question) => {
        mockLocale = locale;
        world([workspace('acme', 'Acme'), workspace('beta', 'Beta'), workspace('gamma', 'Gamma')], ['acme', 'gamma']);
        const { container } = render(await NewWorkItemPage());
        expect(screen.getByText(question)).toBeInTheDocument();
        expect(screen.getAllByRole('link').map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
            [expect.stringContaining('Acme'), '/t/acme/pm?create=1'],
            [expect.stringContaining('Gamma'), '/t/gamma/pm?create=1'],
        ]);
        expect(await axe(container)).toHaveNoViolations();
    });
});
