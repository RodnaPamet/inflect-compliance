/**
 * #6044 (auditor step 15b) — the External auditors pane offers only what the
 * server takes: download on Evidence alone and only while it is viewed, audit
 * cycles only for a cycle-limited grant, and the invitation body carries just
 * the viewed areas. Revoking asks first, says the access cannot come back, and
 * a revoked grant offers no change.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/external-auditors',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const href = (path: string) => `/t/acme${path.startsWith('/') ? path : `/${path}`}`;
    return { useTenantHref: () => href, useTenantApiUrl: () => (p: string) => `/api/t/acme${p}` };
});

import { ExternalAuditorsClient } from '@/app/t/[tenantSlug]/(app)/admin/external-auditors/ExternalAuditorsClient';
import type { ExternalAuditorRow, ExternalAuditorsView } from '@/app-layer/usecases/external-auditors';
import en from '../../messages/en.json';

const ea = en.admin.externalAuditors;

const row = (over: Partial<ExternalAuditorRow> = {}): ExternalAuditorRow => ({
    grantId: 'g-1',
    state: 'ACTIVE',
    userId: 'u-1',
    name: 'Grace Auditor',
    email: 'grace@firm.test',
    inviteId: null,
    scopeMode: 'WORKSPACE',
    areas: [{ area: 'EVIDENCE', canView: true, canDownload: true }],
    cycles: [],
    expiresAt: '2027-03-01T23:59:59.999Z',
    revokedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...over,
});

const view = (auditors: ExternalAuditorRow[] = []): ExternalAuditorsView => ({
    auditors,
    cycles: [{ id: 'c-1', name: 'FY26 audit', status: 'PLANNING' }],
    template: { scopeMode: 'WORKSPACE', expiryDays: 90, areas: [{ area: 'CONTROLS', canView: true, canDownload: false }], saved: false },
});

type Call = { url: string; method: string; body: Record<string, unknown> };
let calls: Call[] = [];

function stubFetch(respond: (call: Call) => { status: number; body: unknown }) {
    calls = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : {} };
        calls.push(call);
        const { status, body } = respond(call);
        return { ok: status < 400, status, json: async () => body } as Response;
    }) as unknown as typeof fetch;
}

const byId = (id: string) => document.getElementById(id) as HTMLElement | null;

function renderPane(auditors: ExternalAuditorRow[] = []) {
    return render(<ExternalAuditorsClient tenantSlug="acme" initial={view(auditors)} title={ea.title} />);
}

beforeEach(() => {
    window.history.replaceState({}, '', '/t/acme/admin/external-auditors');
});

describe('the invitation form', () => {
    it('offers download on Evidence only, and only while Evidence is viewed', async () => {
        stubFetch(() => ({ status: 200, body: view() }));
        renderPane();
        fireEvent.click(byId('external-auditor-invite-btn')!);
        await screen.findByText(ea.invite.title);

        const downloads = document.querySelectorAll('[id^="external-auditor-invite-download-"]');
        expect([...downloads].map((d) => d.id)).toEqual(['external-auditor-invite-download-EVIDENCE']);
        expect(byId('external-auditor-invite-download-EVIDENCE')).toBeDisabled();

        fireEvent.click(byId('external-auditor-invite-view-EVIDENCE')!);
        expect(byId('external-auditor-invite-download-EVIDENCE')).not.toBeDisabled();
    });

    it('asks for audit cycles only for a grant limited to cycles', async () => {
        stubFetch(() => ({ status: 200, body: view() }));
        renderPane();
        fireEvent.click(byId('external-auditor-invite-btn')!);
        await screen.findByText(ea.invite.title);

        expect(byId('external-auditor-invite-cycles')).toBeNull();
        fireEvent.click(byId('external-auditor-invite-scope-CYCLES')!);
        expect(byId('external-auditor-invite-cycles')).not.toBeNull();
        fireEvent.change(byId('external-auditor-invite-email')!, { target: { value: 'grace@firm.test' } });
        // No cycle chosen: the form says so and does not send.
        expect(screen.getByTestId('external-auditor-invite-problem')).toHaveTextContent(ea.problem.NO_CYCLE);
        expect(byId('external-auditor-invite-submit')).toBeDisabled();
    });

    it('starts from the default, sends only the viewed areas, and shows the link', async () => {
        stubFetch((call) =>
            call.method === 'POST'
                ? { status: 201, body: { grantId: 'g-2', inviteId: 'i-2', url: '/invite/tok123', emailSent: false } }
                : { status: 200, body: view() },
        );
        renderPane();
        fireEvent.click(byId('external-auditor-invite-btn')!);
        await screen.findByText(ea.invite.title);

        // The default shares Controls.
        expect(byId('external-auditor-invite-view-CONTROLS')).toHaveAttribute('data-state', 'checked');
        fireEvent.click(byId('external-auditor-invite-view-EVIDENCE')!);
        fireEvent.click(byId('external-auditor-invite-download-EVIDENCE')!);
        fireEvent.change(byId('external-auditor-invite-email')!, { target: { value: ' grace@firm.test ' } });
        fireEvent.click(byId('external-auditor-invite-submit')!);

        await screen.findByTestId('external-auditor-invite-sent');
        const post = calls.find((c) => c.method === 'POST')!;
        expect(post.url).toBe('/api/t/acme/admin/external-auditors');
        expect(post.body.email).toBe('grace@firm.test');
        const grant = post.body.grant as { areas: unknown[]; scopeMode: string; cycleIds: string[]; expiresAt: string };
        expect(grant.areas).toEqual([
            { area: 'CONTROLS', canView: true, canDownload: false },
            { area: 'EVIDENCE', canView: true, canDownload: true },
        ]);
        expect(grant.scopeMode).toBe('WORKSPACE');
        expect(grant.cycleIds).toEqual([]);
        expect(grant.expiresAt).toMatch(/T23:59:59\.999Z$/);
        expect(screen.getByText(ea.invite.notEmailed)).toBeInTheDocument();
        expect(byId('external-auditor-invite-link')).toHaveTextContent('/invite/tok123');
    });
});

describe('a grant', () => {
    it('is revoked only after a confirmation that says it cannot be restored', async () => {
        stubFetch(() => ({ status: 200, body: view([row({ state: 'REVOKED', revokedAt: '2026-12-03T00:00:00.000Z' })]) }));
        renderPane([row()]);
        fireEvent.click(screen.getByTestId('external-auditor-g-1'));
        await screen.findByTestId('external-auditor-sheet');

        fireEvent.click(byId('external-auditor-revoke')!);
        const title = ea.revoke.title.replace('{name}', 'Grace Auditor');
        await waitFor(() => expect(document.body).toHaveTextContent(title));
        expect(document.body).toHaveTextContent(ea.revoke.descriptionMember);
        expect(calls.some((c) => c.method === 'POST')).toBe(false);

        fireEvent.click(screen.getByRole('button', { name: ea.revoke.confirm }));
        await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/g-1/revoke'))).toBe(true));
    });

    it('offers no change once revoked', async () => {
        stubFetch(() => ({ status: 200, body: view() }));
        renderPane([row({ state: 'REVOKED', revokedAt: '2026-12-03T00:00:00.000Z' })]);
        fireEvent.click(screen.getByTestId('external-auditor-g-1'));
        await screen.findByTestId('external-auditor-sheet');

        expect(screen.getByText(ea.sheet.revokedNotice)).toBeInTheDocument();
        expect(byId('external-auditor-save')).toBeNull();
        expect(byId('external-auditor-revoke')).toBeNull();
    });
});

describe('arriving from the retired auditor list (#6045)', () => {
    it('says the list moved, and only then', () => {
        stubFetch(() => ({ status: 200, body: view() }));
        const { unmount } = render(<ExternalAuditorsClient tenantSlug="acme" initial={view()} title={ea.title} movedFromAuditorsList />);
        expect(screen.getByTestId('external-auditors-moved-notice')).toHaveTextContent(ea.movedNotice);
        unmount();
        renderPane();
        expect(screen.queryByTestId('external-auditors-moved-notice')).toBeNull();
    });
});
