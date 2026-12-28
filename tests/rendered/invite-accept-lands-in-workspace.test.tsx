/**
 * "Accept invitation" lands the invitee in the workspace, not on a page of JSON.
 *
 * For a signed-in invitee, /invite/[token] rendered a plain
 * `<form action="/api/invites/<token>" method="POST">`. That route answers
 * JSON, so the browser navigated to `{"tenantId":…,"slug":…}`. The membership
 * was created, and the user was stranded on raw JSON. The page's comment
 * promised "a thin client form handles the redirect", but there was none.
 *
 * This renders the REAL server page (session and preview mocked) and drives
 * its accept control. It asserts that the control:
 *
 *   - is not a native form submission to the JSON endpoint;
 *   - redeems with a POST to /api/invites/<token>;
 *   - re-mints the session's membership claims (POST /api/auth/session with
 *     the CSRF token) BEFORE navigating, because the Edge tenant-access gate
 *     reads `memberships[]` from the JWT and would otherwise bounce the new
 *     member to /no-tenant;
 *   - navigates to /t/<slug>/dashboard, using the slug the server returned;
 *   - on a refusal, stays on the page, shows the server's reason, and
 *     neither refreshes the session nor navigates.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const pushMock = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: pushMock, replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/invite/tok-abc',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ token: 'tok-abc' }),
}));

// The server page reads its strings through `next-intl/server`; serve them
// from the same English catalogue the root `next-intl` manual mock uses.
jest.mock('next-intl/server', () => {
    // The manual mock's `useTranslations` is a plain factory, not a hook.
    const { useTranslations: translatorFor } = jest.requireMock('next-intl') as {
        useTranslations: (ns: string) => unknown;
    };
    return { getLocale: async () => 'en', getTranslations: async (ns: string) => translatorFor(ns) };
});

const authMock = jest.fn();
jest.mock('@/auth', () => ({ auth: (...a: unknown[]) => authMock(...a) }));

const previewMock = jest.fn();
jest.mock('@/app-layer/usecases/tenant-invites', () => ({
    previewInviteByToken: (...a: unknown[]) => previewMock(...a),
}));

const signOutMock = jest.fn();
jest.mock('next-auth/react', () => ({
    getCsrfToken: jest.fn(async () => 'csrf-1'),
    signOut: (...a: unknown[]) => signOutMock(...a),
}));

import InvitePage from '@/app/invite/[token]/page';

type Answer = { status: number; body: unknown };

function stubFetch(redeem: Answer) {
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === '/api/invites/tok-abc' && init?.method === 'POST') {
            return {
                ok: redeem.status >= 200 && redeem.status < 300,
                status: redeem.status,
                json: async () => redeem.body,
            } as unknown as Response;
        }
        if (u === '/api/auth/session' && init?.method === 'POST') {
            return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
        }
        throw new Error(`unexpected fetch: ${init?.method ?? 'GET'} ${u}`);
    }) as unknown as typeof fetch;
}

const calls = () =>
    (global.fetch as jest.Mock).mock.calls.map(([url, init]) => ({
        url: String(url),
        method: (init as RequestInit | undefined)?.method,
        body: (init as RequestInit | undefined)?.body,
    }));

async function renderSignedInInvitee(more: { role?: string; projects?: string[] | null } = {}) {
    authMock.mockResolvedValue({ user: { id: 'u-1', email: 'invitee@example.com' } });
    previewMock.mockResolvedValue({
        tenantName: 'Acme',
        tenantSlug: 'acme',
        role: 'EDITOR',
        expiresAt: new Date('2026-11-01T00:00:00Z'),
        matchesSession: true,
        projects: null,
        ...more,
    });
    const ui = await InvitePage({
        params: Promise.resolve({ token: 'tok-abc' }),
    });
    render(ui);
    return screen.getByRole('button', { name: 'Accept invitation' });
}

beforeEach(() => {
    pushMock.mockReset();
    authMock.mockReset();
    previewMock.mockReset();
});

describe('/invite/[token] — accepting as the signed-in invitee', () => {
    it('redeems, re-mints the session claims, then navigates to the workspace dashboard', async () => {
        stubFetch({ status: 200, body: { tenantId: 't-1', slug: 'acme-workspace', role: 'EDITOR' } });
        const accept = await renderSignedInInvitee();

        // Not a native submission to the JSON endpoint — that is the bug.
        expect(accept.closest('form')?.getAttribute('action') ?? null).not.toBe('/api/invites/tok-abc');

        fireEvent.click(accept);

        await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/t/acme-workspace/dashboard'));
        expect(pushMock).toHaveBeenCalledTimes(1);

        const [redeem, refresh] = calls();
        expect(calls()).toHaveLength(2);
        expect({ url: redeem.url, method: redeem.method }).toEqual({
            url: '/api/invites/tok-abc',
            method: 'POST',
        });
        expect({ url: refresh.url, method: refresh.method }).toEqual({
            url: '/api/auth/session',
            method: 'POST',
        });
        expect(JSON.parse(String(refresh.body))).toEqual({ csrfToken: 'csrf-1', data: {} });

        // The claims are refreshed BEFORE the navigation the Edge gate will judge.
        const fetchMock = global.fetch as jest.Mock;
        expect(fetchMock.mock.invocationCallOrder[1]).toBeLessThan(pushMock.mock.invocationCallOrder[0]);
    });

    it('on a named refusal, stays on the page with the translated reason and does not navigate (#4689)', async () => {
        const english =
            'Invite email does not match signed-in user. Ask your admin to send a new invite to your email address.';
        stubFetch({
            status: 403,
            body: { error: { code: 'FORBIDDEN', message: english, details: { reason: 'INVITE_EMAIL_MISMATCH' } } },
        });
        const accept = await renderSignedInInvitee();

        fireEvent.click(accept);

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(
            'This invitation was sent to a different email address from the account you signed in with',
        );
        // The page's own sentence, not the server's English.
        expect(alert).not.toHaveTextContent(english);
        expect(pushMock).not.toHaveBeenCalled();
        expect(calls().map((c) => c.url)).toEqual(['/api/invites/tok-abc']);
        // The control is usable again, so the user can retry or switch account.
        expect(screen.getByRole('button', { name: 'Accept invitation' })).not.toBeDisabled();
    });
    it('falls back to the server message for a refusal that names no reason', async () => {
        stubFetch({ status: 429, body: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } } });
        const accept = await renderSignedInInvitee();

        fireEvent.click(accept);

        expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
    });

    it('renders nothing from the query string (#4689)', async () => {
        authMock.mockResolvedValue({ user: { id: 'u-1', email: 'invitee@example.com' } });
        previewMock.mockResolvedValue({
            tenantName: 'Acme',
            tenantSlug: 'acme',
            role: 'EDITOR',
            expiresAt: new Date('2026-11-01T00:00:00Z'),
            matchesSession: true,
            projects: null,
        });
        // A link once could put any sentence here, beside the workspace's name.
        const ui = await (InvitePage as unknown as (p: unknown) => ReturnType<typeof InvitePage>)({
            params: Promise.resolve({ token: 'tok-abc' }),
            searchParams: Promise.resolve({ error: 'Your account is locked. Call +1 555 0100.' }),
        });
        render(ui);

        expect(screen.queryByText(/Call \+1 555 0100/)).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

describe('/invite/[token] — a guest of a project (module map, 8.4g)', () => {
    it('says which projects it opens, and lands them where the edge sends a guest on', async () => {
        stubFetch({ status: 200, body: { tenantId: 't-1', slug: 'acme', role: 'PROJECT_GUEST' } });
        const accept = await renderSignedInInvitee({ role: 'PROJECT_GUEST', projects: ['Bridge', 'Quay'] });
        // The names go into a counted sentence, which this suite's plain translator leaves as it is.
        expect(document.getElementById('invite-guest-projects')).toHaveTextContent('{projects}');
        fireEvent.click(accept);
        // The workspace's own first page sends a guest on to their projects (the edge).
        await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/t/acme/dashboard'));
    });

    it('offers no acceptance of one that opens nothing now, which would only use it up', async () => {
        stubFetch({ status: 200, body: {} });
        await expect(renderSignedInInvitee({ role: 'PROJECT_GUEST', projects: [] })).rejects.toThrow(/Accept invitation/);
        expect(screen.getByText(/This invitation opens no project now/)).toBeInTheDocument();
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

describe('/invite/[token] — signed in as a different account (#4853)', () => {
    it('offers a sign-out that returns here, and no sign-in that would use up the invite', async () => {
        authMock.mockResolvedValue({ user: { id: 'u-2', email: 'someone-else@example.com' } });
        previewMock.mockResolvedValue({
            tenantName: 'Acme',
            tenantSlug: 'acme',
            role: 'EDITOR',
            expiresAt: new Date('2026-11-01T00:00:00Z'),
            matchesSession: false,
            projects: null,
        });
        render(await InvitePage({ params: Promise.resolve({ token: 'tok-abc' }) }));

        expect(screen.queryByRole('link', { name: 'Sign in to accept' })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Sign out and use another account' }));

        expect(signOutMock).toHaveBeenCalledWith({ callbackUrl: '/invite/tok-abc' });
    });
});
