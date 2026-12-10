/**
 * The sign-in page on an Infleqt Audit host (0d): its name and mark, and no
 * "create your organization", because a firm is set up by the operator and a
 * client is invited. An invitation's account still registers there. The
 * register route refuses a new organization on that host as well
 * (`tests/unit/register-refusal-codes.test.ts`).
 */
import { render, screen, waitFor } from '@testing-library/react';

let searchParams = new URLSearchParams();
jest.mock('next/navigation', () => ({ useSearchParams: () => searchParams }));
jest.mock('next-auth/react', () => ({
    getProviders: jest.fn(async () => ({ credentials: { id: 'credentials' } })),
    signIn: jest.fn(),
}));
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => (key: string) => {
        const v = ns.split('.').concat(key.split('.')).reduce(
            (o: unknown, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
        return typeof v === 'string' ? v : key;
    };
    const cache = new Map<string, unknown>();
    return {
        useTranslations: (ns: string) => {
            if (!cache.has(ns)) cache.set(ns, make(ns));
            return cache.get(ns);
        },
        useLocale: () => 'en',
    };
});

import LoginPage from '@/app/login/page';

const L = require('../../messages/en.json').login;

let uiConfig: unknown;
beforeEach(() => {
    searchParams = new URLSearchParams();
    global.fetch = jest.fn(async (url: string) =>
        String(url).endsWith('/api/auth/ui-config')
            ? { ok: true, status: 200, json: async () => uiConfig }
            : { ok: false, status: 404, json: async () => null },
    ) as unknown as typeof fetch;
});

describe('on an Infleqt Audit host', () => {
    beforeEach(() => {
        uiConfig = { credentialsFormHidden: false, brand: 'AUDIT', selfSignUpOffered: false };
    });

    it('names Infleqt Audit, shows its mark and offers no sign-up', async () => {
        const { container } = render(<LoginPage />);
        expect(await screen.findByText(L.invitationOnly)).toBeTruthy();
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(L.titleAudit);
        expect(container.querySelector('[data-testid="infleqt-audit-mark"]')).not.toBeNull();
        expect(screen.queryByRole('button', { name: L.registerLink })).toBeNull();
    });

    it('still lets an invitee register their account', async () => {
        searchParams = new URLSearchParams('callbackUrl=/invite/result');
        render(<LoginPage />);
        expect(await screen.findByRole('button', { name: L.registerLink })).toBeTruthy();
        expect(screen.queryByText(L.invitationOnly)).toBeNull();
    });
});

describe('on any other host', () => {
    it('is Inflect Compliance with sign-up, as before', async () => {
        uiConfig = { credentialsFormHidden: false, brand: 'COMPLIANCE', selfSignUpOffered: true };
        const { container } = render(<LoginPage />);
        expect(await screen.findByRole('button', { name: L.registerLink })).toBeTruthy();
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(L.title);
        expect(container.querySelector('[data-testid="infleqt-audit-mark"]')).toBeNull();
    });

    it('an older server that sends no brand keeps sign-up', async () => {
        uiConfig = { credentialsFormHidden: false };
        render(<LoginPage />);
        await waitFor(() => expect(screen.getByRole('button', { name: L.registerLink })).toBeTruthy());
    });
});
