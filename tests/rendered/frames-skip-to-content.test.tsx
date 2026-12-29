/**
 * The link past the navigation (WCAG 2.4.1, #6711) in the three frames beside
 * the product's own: a guest's of a project, an audit firm's Client's and an
 * External auditor's. Each has six stops or more before its page. The
 * product's frame is held by `app-shell-frame-landmarks.test.tsx`.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import type { ReactElement } from 'react';

jest.mock('next-intl/server', () => {
    const { useTranslations: translatorFor } = jest.requireMock('next-intl') as { useTranslations: (ns: string) => unknown };
    return { getTranslations: async (ns: string) => translatorFor(ns), getLocale: async () => 'en' };
});
jest.mock('next/navigation', () => ({
    usePathname: () => '/t/acme/pm/projects',
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
}));
jest.mock('next-auth/react', () => ({ signOut: jest.fn() }));
jest.mock('@/components/layout/notifications-bell', () => ({ NotificationsBell: () => <button type="button">Notifications</button> }));
jest.mock('@/lib/i18n/date-format-server', () => ({ getDateFormatters: async () => ({ formatDate: () => '1 Mar 2027' }) }));
jest.mock('@/app/t/[tenantSlug]/client/load', () => ({ loadClient: async () => ({ ctx: {}, workspaceName: 'Acme', firmName: 'Audit firm' }) }));
jest.mock('@/app/t/[tenantSlug]/external-audit/load', () => ({
    loadExternalAudit: async () => ({
        overview: {
            workspaceName: 'Acme',
            granted: true,
            grantedBy: 'Ana',
            expiresAt: '2027-03-01T00:00:00.000Z',
            cycles: null,
            areas: ['CONTROLS', 'EVIDENCE', 'POLICIES', 'RISKS'].map((area) => ({ area })),
        },
    }),
}));

import ClientLayout from '@/app/t/[tenantSlug]/client/layout';
import ExternalAuditLayout from '@/app/t/[tenantSlug]/external-audit/layout';
import { GuestFrame } from '@/components/guest/GuestFrame';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { TooltipProvider } from '@/components/ui/tooltip';

const page = <button type="button">On the page</button>;
const params = Promise.resolve({ tenantSlug: 'acme' });
const FRAMES: Array<[string, () => Promise<ReactElement>]> = [
    [
        'a guest’s',
        async () => (
            <TenantProvider
                value={{
                    userId: 'u-guest', tenantId: 't-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'READER', membershipRole: 'PROJECT_GUEST',
                    permissions: { canRead: false, canWrite: false, canAdmin: false, canAudit: false, canExport: false },
                    appPermissions: getPermissionsForRole('PROJECT_GUEST'), modules: { processCanvas: false },
                }}
            >
                <GuestFrame otherWorkspaces>{page}</GuestFrame>
            </TenantProvider>
        ),
    ],
    ['a client’s', () => ClientLayout({ children: page, params })],
    ['an external auditor’s', () => ExternalAuditLayout({ children: page, params })],
];

beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ count: 2 }) })) as unknown as typeof fetch;
});

describe.each(FRAMES)('%s frame', (_whose, frame) => {
    it('gives a keyboard the page after one press, past all that stands before it', async () => {
        const user = userEvent.setup();
        const { container } = render(<TooltipProvider>{await frame()}</TooltipProvider>);
        const main = screen.getByRole('main');
        const before = [...container.querySelectorAll<HTMLElement>('a[href],button,[tabindex="0"]')].filter((el) => !main.contains(el));
        expect(before.length).toBeGreaterThan(5);

        await user.tab();
        const link = screen.getByRole('link', { name: 'Skip to content' });
        expect(link).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(main).toHaveFocus();
        expect(window.location.hash).toBe('');
        await user.tab();
        expect(screen.getByRole('button', { name: 'On the page' })).toHaveFocus();
        expect(await axe(container)).toHaveNoViolations();
    });
});
