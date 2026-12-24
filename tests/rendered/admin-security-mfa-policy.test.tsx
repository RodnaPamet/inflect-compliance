/**
 * The tenant Security & MFA page shows a refusal's sentence, not
 * "[object Object]", and describes the Disabled policy as it behaves.
 *
 * Every refusal from these routes comes through `withApiErrorHandling`, whose
 * body is `{ error: { code, message, requestId } }`
 * (src/lib/errors/types.ts::toApiErrorResponse). The page used to do
 * `new Error(data.error || fallback)`, and `new Error(object)` stringifies it.
 * The REQUIRED refusal is the one an admin meets first: `updateTenantMfaPolicy`
 * refuses it with a 400 until an active owner or admin has enrolled.
 *
 * Disabled used to read "Users cannot enroll". Under DISABLED the sign-in jwt
 * callback sets `mfaPending = false` for everyone (src/auth.ts), and nothing on
 * the enrolment path reads the policy (`startMfaEnrollment`, the personal MFA
 * page), so users can still enrol and are simply never asked for a code.
 *
 * A failed settings read used to leave the page on its starting values —
 * Disabled and no session age — with no error, and Save then wrote those over
 * the real settings (#4117). It now shows the server's sentence and Save is off.
 */
import * as React from 'react';
import { cleanup, render, fireEvent, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/admin/security',
    useSearchParams: () => new URLSearchParams(),
}));

import AdminSecurityPage from '@/app/t/[tenantSlug]/(app)/admin/security/page';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole } from '@/lib/permissions';
import { BACK_LINK_ATTR } from '@/components/layout/breadcrumbs-store';

const REQUIRED_REFUSAL =
    'Cannot enable REQUIRED MFA: at least one active owner or admin must be enrolled in MFA first. ' +
    'Please set up MFA for your account before enabling this policy.';

/** The canonical error envelope `toApiErrorResponse` writes. */
const refusal = (status: number, code: string, message: string) =>
    ({
        ok: false,
        status,
        json: async () => ({ error: { code, message, requestId: 'req-1' } }),
    }) as unknown as Response;

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

const SECURITY = (
    require('../../messages/en.json') as { admin: { security: Record<string, string> } }
).admin.security;

function mount(overrides: Record<string, (init?: RequestInit) => Response> = {}) {
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? 'GET';
        const key = `${method} ${u.replace(/^.*\/api\/t\/acme/, '')}`;
        if (overrides[key]) return overrides[key](init);
        if (key === 'GET /security/mfa/policy') return ok({ mfaPolicy: 'OPTIONAL', sessionMaxAgeMinutes: null });
        // The two embedded cards read admin settings this test does not cover;
        // a refusal puts them in their own "unavailable" state.
        return refusal(403, 'FORBIDDEN', 'Forbidden');
    }) as unknown as typeof fetch;
    render(
        <TooltipProvider>
            <TenantProvider
                value={{
                    userId: 'admin-1',
                    tenantId: 'tenant-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'OWNER',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                    appPermissions: getPermissionsForRole('OWNER'),
                    modules: { processCanvas: false },
                }}
            >
                <AdminSecurityPage />
            </TenantProvider>
        </TooltipProvider>,
    );
}

async function loaded() {
    return waitFor(() => {
        const save = document.getElementById('security-save-btn');
        if (!save) throw new Error('settings not loaded yet');
        return save;
    });
}

describe('admin Security & MFA page', () => {
    afterEach(() => jest.restoreAllMocks());

    it('says every sign-in needs a code when the server says so, and only then', async () => {
        mount();
        await loaded();
        expect(document.getElementById('security-mfa-every-sign-in')).toBeNull();

        cleanup();
        mount({
            'GET /security/mfa/policy': () =>
                ok({ mfaPolicy: 'DISABLED', sessionMaxAgeMinutes: null, everySignInOwesACode: true }),
        });
        await loaded();
        expect(document.getElementById('security-mfa-every-sign-in')).toHaveTextContent(SECURITY.mfaEverySignInRequired);
    });

    it('shows the server sentence when switching to Required is refused', async () => {
        mount({ 'PUT /security/mfa/policy': () => refusal(400, 'BAD_REQUEST', REQUIRED_REFUSAL) });
        const save = await loaded();

        fireEvent.click(screen.getByRole('radio', { name: /Required/ }));
        fireEvent.click(save);

        expect(await screen.findByText(REQUIRED_REFUSAL)).toBeInTheDocument();
        expect(screen.queryByText('[object Object]')).not.toBeInTheDocument();
        const put = (global.fetch as jest.Mock).mock.calls.find(([, init]) => init?.method === 'PUT');
        expect(JSON.parse(put?.[1]?.body as string)).toEqual({ mfaPolicy: 'REQUIRED', sessionMaxAgeMinutes: null });
    });

    it('shows the server sentence when revoking every session is refused', async () => {
        // Confirmed in the product's dialog now, not the browser's `confirm()` (#4117).
        mount({ 'POST /security/sessions/revoke-all': () => refusal(403, 'FORBIDDEN', 'You do not have permission to revoke sessions.') });
        await loaded();

        fireEvent.click(document.getElementById('revoke-all-sessions-btn') as HTMLElement);
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: SECURITY.revokeAllConfirmLabel }));

        expect(await screen.findByText('You do not have permission to revoke sessions.')).toBeInTheDocument();
        expect(screen.queryByText('[object Object]')).not.toBeInTheDocument();
    });

    // The one-member refusal moved to admin-security-sessions.test.tsx with the
    // people picker that replaced the user-id box (#4117).

    it('a failed settings load shows the server sentence and turns Save off, instead of showing Disabled', async () => {
        mount({ 'GET /security/mfa/policy': () => refusal(500, 'INTERNAL', 'The settings store is unavailable.') });
        const save = await loaded();

        const notice = await screen.findByTestId('security-settings-load-error');
        expect(notice).toHaveTextContent('The settings store is unavailable.');
        expect(notice).toHaveTextContent(SECURITY.saveBlockedUntilLoaded);
        // Saving from here would write the starting values over the real ones.
        expect(save).toBeDisabled();
        // And the page does not claim a policy it never read.
        expect(screen.getAllByRole('radio')).toHaveLength(3);
        for (const radio of screen.getAllByRole('radio')) {
            expect(radio).not.toBeChecked();
        }
    });

    it('warns before Required that single sign-on does not skip the code, instead of promising break-glass through it', async () => {
        // Every sign-in, SSO included, sets `mfaPending` under REQUIRED
        // (src/auth.ts, the MFA enforcement block reads no sign-in method), and
        // there are no backup codes. The notice used to say "Break-glass admin
        // access is preserved via SSO if configured", which is the opposite.
        mount();
        await loaded();

        fireEvent.click(screen.getByRole('radio', { name: /Required/ }));
        const notice = (await screen.findByText('Before enabling Required MFA:')).parentElement as HTMLElement;

        expect(notice).toHaveTextContent('Single sign-on does not skip the code, and there are no backup codes');
        expect(notice).not.toHaveTextContent(/preserved via SSO/i);
    });

    it('describes Disabled as no sign-in check, with enrolment still open', async () => {
        mount();
        await loaded();

        const disabled = screen.getByRole('radio', { name: /Disabled/ }).closest('label') as HTMLElement;
        expect(disabled).toHaveTextContent(
            'This workspace adds no MFA check of its own at sign-in, even for users who have enrolled. ' +
                'Users can still set up an authenticator app or a passkey, and existing enrollments are kept.',
        );
        expect(disabled).not.toHaveTextContent(/cannot enroll/i);
    });
});

// #4972 — both settings are named, so a screen reader announces what they set.
describe('admin Security & MFA page — the settings are named', () => {
    afterEach(() => jest.restoreAllMocks());

    it('the MFA policy is a named radio group on the stored policy', async () => {
        mount();
        await loaded();
        const group = screen.getByRole('radiogroup', { name: SECURITY.mfaPolicyTitle });
        expect(within(group).getAllByRole('radio')).toHaveLength(3);
        expect(within(group).getByRole('radio', { name: /Optional/ })).toBeChecked();
    });

    it('the maximum session age field is named by its label, and a typed value is saved', async () => {
        mount({ 'PUT /security/mfa/policy': () => ok({ mfaPolicy: 'OPTIONAL', sessionMaxAgeMinutes: 480 }) });
        const save = await loaded();
        const field = screen.getByRole('spinbutton', { name: SECURITY.maxSessionAgeLabel });
        fireEvent.change(field, { target: { value: '480' } });
        fireEvent.click(save);
        await waitFor(() => {
            const put = (global.fetch as jest.Mock).mock.calls.find(([, init]) => init?.method === 'PUT');
            expect(JSON.parse(put?.[1]?.body as string)).toEqual({ mfaPolicy: 'OPTIONAL', sessionMaxAgeMinutes: 480 });
        });
    });

    it('the loaded page shows one back link, so a phone hides the breadcrumb trail', async () => {
        // A phone has no top chrome: the inline trail yields to a back link
        // (`PHONE_TRAIL_CLASS`), so a page with no back link showed the whole
        // trail as its only way out, unlike every other admin page.
        mount();
        await loaded();
        const back = screen.getAllByTestId('page-header-back');
        expect(back).toHaveLength(1);
        expect(back[0]).toHaveAttribute(BACK_LINK_ATTR);
    });
});
