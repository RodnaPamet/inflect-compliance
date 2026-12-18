/**
 * #6039 — the evidence request screens.
 *
 *   • the list narrows by audit, status, "mine" and overdue, and by search;
 *   • the history lists the request's stamps in time order, with a return reason;
 *   • the buttons on a request are exactly its `actions` — nothing the server
 *     would refuse, nothing it would take hidden;
 *   • Return needs a reason before it can be sent;
 *   • opening asks about email, and Skip and Send reach the wire as
 *     `notifyByEmail` false and true;
 *   • a new request is saved as a draft, or refused locally when "Request" has
 *     nobody to ask;
 *   • the audit pane counts the outstanding requests and offers Request only to
 *     someone doing fieldwork on an audit still open.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = walk(walk(en, ns), key);
            if (typeof v !== 'string') return key;
            if (params) {
                // A minimal ICU plural: pick `one` for 1, `other` otherwise.
                v = (v as string).replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, p, one, other) =>
                    (Number(params[p]) === 1 ? one : other).replace(/#/g, String(params[p])),
                );
                for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            }
            return v as string;
        };
        Object.assign(t, { has: (key: string) => typeof walk(walk(en, ns), key) === 'string' });
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    // Inflect Compliance: the panel offers no copy-forward (Infleqt Audit 1d).
    useStoredEdition: () => undefined,
}));

const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
    useToastWithUndo: () => jest.fn(),
}));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
// The people pickers fetch the roster; these tests drive the form's own rules.
jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: (props: { id: string }) => <div data-testid={props.id} />,
}));

import { filterRequests } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';
import { requestHistory } from '@/lib/audit-evidence-requests/history';
import { RequestActions, requestActionLayout } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestActions';
import { RequestFormModal } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormModal';
import { AuditRequestsPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/AuditRequestsPanel';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';

function row(over: Partial<EvidenceRequestRow> = {}): EvidenceRequestRow {
    return {
        id: 'r-1',
        auditId: 'a-1',
        auditTitle: 'Q4 access audit',
        number: 1,
        label: 'R-1',
        title: 'Leaver list',
        description: null,
        control: null,
        checklistItem: null,
        dueDate: null,
        overdue: false,
        status: 'OPEN',
        requesters: [{ id: 'auditor-1', name: 'Ana' }],
        requestees: [{ id: 'client-1', name: 'Ben' }],
        evidence: [],
        createdByUserId: 'auditor-1',
        createdAt: '2026-12-01T09:00:00.000Z',
        openedAt: '2026-12-01T09:05:00.000Z',
        submittedAt: null,
        submittedByUserId: null,
        responseNote: null,
        decidedAt: null,
        decidedByUserId: null,
        returnReason: null,
        cancelledAt: null,
        actions: { edit: false, link: false, transitions: [] },
        ...over,
    };
}

let fetchMock: jest.Mock;
beforeEach(() => {
    jest.clearAllMocks();
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => row() }));
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
});
afterEach(cleanup);

describe('the list filter', () => {
    const rows = [
        row({ id: 'a', auditId: 'a-1', status: 'OPEN', overdue: true }),
        row({ id: 'b', auditId: 'a-2', status: 'SUBMITTED', title: 'Firewall rules', requestees: [{ id: 'auditor-1', name: 'Me' }] }),
        row({ id: 'c', auditId: 'a-1', status: 'ACCEPTED', requesters: [{ id: 'someone', name: 'X' }] }),
    ];
    const ids = (out: EvidenceRequestRow[]) => out.map((r) => r.id);

    const team = { view: 'TEAM' as const, showFinished: true };

    it('narrows by audit, status, overdue and search', () => {
        expect(ids(filterRequests(rows, {}, '', 'auditor-1', team))).toEqual(['a', 'b', 'c']);
        expect(ids(filterRequests(rows, { audit: ['a-1'] }, '', 'auditor-1', team))).toEqual(['a', 'c']);
        expect(ids(filterRequests(rows, { status: ['SUBMITTED', 'ACCEPTED'] }, '', 'auditor-1', team))).toEqual(['b', 'c']);
        expect(ids(filterRequests(rows, { overdue: ['OVERDUE'] }, '', 'auditor-1', team))).toEqual(['a']);
        expect(ids(filterRequests(rows, {}, 'firewall', 'auditor-1', team))).toEqual(['b']);
    });

    it('"My requests" are those I ask or am asked', () => {
        const mine = { view: 'MINE' as const, showFinished: true };
        expect(ids(filterRequests(rows, {}, '', 'auditor-1', mine))).toEqual(['a', 'b']);
        expect(ids(filterRequests(rows, {}, '', 'someone', mine))).toEqual(['c']);
        expect(ids(filterRequests(rows, {}, '', 'nobody', mine))).toEqual([]);
    });

    it('leaves accepted and cancelled requests out until shown, unless the status filter names them', () => {
        const hidden = { view: 'TEAM' as const, showFinished: false };
        const more = [...rows, row({ id: 'd', status: 'CANCELLED' })];
        expect(ids(filterRequests(more, {}, '', 'auditor-1', hidden))).toEqual(['a', 'b']);
        expect(ids(filterRequests(more, { status: ['CANCELLED'] }, '', 'auditor-1', hidden))).toEqual(['d']);
    });
});

describe('the history', () => {
    it('lists the stamps in time order, names the people, and keeps a return reason', () => {
        const r = row({
            status: 'RETURNED',
            submittedAt: '2026-12-02T10:00:00.000Z',
            submittedByUserId: 'client-1',
            decidedAt: '2026-12-03T10:00:00.000Z',
            decidedByUserId: 'auditor-1',
            returnReason: 'Wrong quarter',
        });
        const events = requestHistory(r);
        expect(events.map((e) => [e.step, e.byUserId])).toEqual([
            ['CREATED', 'auditor-1'],
            ['OPENED', null],
            ['SUBMITTED', 'client-1'],
            ['RETURNED', 'auditor-1'],
        ]);
        expect(events[3].note).toBe('Wrong quarter');
    });

    it('calls a decision an acceptance only while the request is accepted', () => {
        const r = row({ status: 'ACCEPTED', submittedAt: '2026-12-02T10:00:00.000Z', decidedAt: '2026-12-03T10:00:00.000Z', returnReason: 'old' });
        const last = requestHistory(r).at(-1)!;
        expect([last.step, last.note]).toEqual(['ACCEPTED', null]);
    });
});

describe('the buttons on a request', () => {
    it('are exactly the request’s actions', () => {
        render(
            <RequestActions
                request={row({ actions: { edit: true, link: false, transitions: ['ACCEPT', 'RETURN', 'CANCEL'] } })}
                onChanged={jest.fn()}
                onEdit={jest.fn()}
            />,
        );
        // The next step and Return beside it; Edit and Cancel behind "More" (4Ub, decision 107).
        expect(document.getElementById('evidence-request-accept')).not.toBeNull();
        expect(document.getElementById('evidence-request-return')).not.toBeNull();
        expect(document.getElementById('evidence-request-edit')).toBeNull();
        fireEvent.click(screen.getByTestId('action-cluster-more'));
        expect(document.getElementById('evidence-request-edit')).not.toBeNull();
        expect(document.getElementById('evidence-request-cancel')).not.toBeNull();
        expect(document.getElementById('evidence-request-submit')).toBeNull();
        expect(document.getElementById('evidence-request-open')).toBeNull();
    });

    it('lays the header out by the next step, dropping and adding nothing', () => {
        expect(requestActionLayout(['ACCEPT', 'RETURN', 'CANCEL'], true)).toEqual({
            primary: 'ACCEPT',
            secondary: 'RETURN',
            overflow: ['EDIT', 'CANCEL'],
        });
        expect(requestActionLayout(['OPEN', 'CANCEL'], true)).toEqual({ primary: 'OPEN', secondary: null, overflow: ['EDIT', 'CANCEL'] });
        expect(requestActionLayout(['SUBMIT'], false)).toEqual({ primary: 'SUBMIT', secondary: null, overflow: [] });
        expect(requestActionLayout(['REOPEN'], false)).toEqual({ primary: 'REOPEN', secondary: null, overflow: [] });
        expect(requestActionLayout(['CANCEL'], false)).toEqual({ primary: null, secondary: null, overflow: ['CANCEL'] });
        expect(requestActionLayout([], false)).toEqual({ primary: null, secondary: null, overflow: [] });
    });

    it('offers nothing to someone the server gives nothing', () => {
        render(<RequestActions request={row()} onChanged={jest.fn()} onEdit={jest.fn()} />);
        expect(screen.queryByTestId('evidence-request-actions')).toBeNull();
        expect(screen.queryByTestId('action-cluster-more')).toBeNull();
    });

    it('Return waits for a reason, and sends it', async () => {
        const onChanged = jest.fn();
        render(
            <RequestActions
                request={row({ status: 'SUBMITTED', actions: { edit: false, link: false, transitions: ['RETURN'] } })}
                onChanged={onChanged}
            />,
        );
        fireEvent.click(document.getElementById('evidence-request-return')!);
        const confirm = await waitFor(() => {
            const el = document.getElementById('evidence-request-act-confirm');
            expect(el).not.toBeNull();
            return el as HTMLButtonElement;
        });
        expect(confirm.disabled).toBe(true);
        fireEvent.change(document.getElementById('evidence-request-act-text')!, { target: { value: 'Wrong quarter' } });
        expect(confirm.disabled).toBe(false);
        await act(async () => {
            fireEvent.click(confirm);
        });
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/t/acme/audits/evidence-requests/r-1/transition',
            expect.objectContaining({ method: 'POST' }),
        );
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ transition: 'RETURN', reason: 'Wrong quarter' });
        expect(onChanged).toHaveBeenCalled();
    });

    it.each([
        ['evidence-request-email-skip', false],
        ['evidence-request-email-send', true],
    ])('opening asks about email: %s sends notifyByEmail %s', async (button, notify) => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ opened: [row()] }) });
        render(
            <RequestActions
                request={row({ status: 'DRAFT', openedAt: null, actions: { edit: true, link: false, transitions: ['OPEN', 'CANCEL'] } })}
                onChanged={jest.fn()}
            />,
        );
        fireEvent.click(document.getElementById('evidence-request-open')!);
        await waitFor(() => expect(document.getElementById(button)).not.toBeNull());
        await act(async () => {
            fireEvent.click(document.getElementById(button)!);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/evidence-requests/open');
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ requestIds: ['r-1'], notifyByEmail: notify });
    });
});

describe('the request form', () => {
    function renderForm(onSaved = jest.fn()) {
        render(
            <RequestFormModal open setOpen={jest.fn()} tenantSlug="acme" auditId="a-1" checklistItems={[]} onSaved={onSaved} />,
        );
        return onSaved;
    }

    it('saves a draft with nobody asked yet', async () => {
        const onSaved = renderForm();
        await waitFor(() => expect(document.getElementById('evidence-request-title')).not.toBeNull());
        fireEvent.change(document.getElementById('evidence-request-title')!, { target: { value: 'Leaver list' } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-save-draft')!);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/evidence-requests');
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
            auditId: 'a-1',
            title: 'Leaver list',
            requesteeIds: [],
            requesterIds: [],
            open: false,
        });
        expect(onSaved).toHaveBeenCalled();
    });

    it('will not Request with nobody to ask, and sends nothing', async () => {
        renderForm();
        await waitFor(() => expect(document.getElementById('evidence-request-title')).not.toBeNull());
        fireEvent.change(document.getElementById('evidence-request-title')!, { target: { value: 'Leaver list' } });
        fireEvent.click(document.getElementById('evidence-request-request')!);
        expect(screen.getByRole('alert').textContent).toContain('Choose at least one person to ask');
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('the audit pane', () => {
    const list = {
        requests: [
            row({ id: 'a', status: 'OPEN' }),
            row({ id: 'b', status: 'SUBMITTED', label: 'R-2' }),
            row({ id: 'c', status: 'ACCEPTED', label: 'R-3' }),
            row({ id: 'd', status: 'DRAFT', label: 'R-4' }),
        ],
        truncated: false,
    };

    it('counts the outstanding requests and offers Request to fieldwork on an open audit', () => {
        swr.mockReturnValue({ data: list, isLoading: false, mutate: jest.fn() });
        render(<AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly={false} mayDoFieldwork checklistItems={[]} />);
        expect(swr).toHaveBeenCalledWith('/audits/evidence-requests?auditId=a-1');
        expect(screen.getByText('Evidence requests (2 open)')).toBeTruthy();
        expect(document.getElementById('new-audit-evidence-request-btn')).not.toBeNull();
        expect(document.getElementById('copy-forward-evidence-requests-btn')).toBeNull();
        expect(document.getElementById('audit-evidence-request-link-c')?.getAttribute('href')).toBe('/t/acme/audits/requests/c');
    });

    it('offers no Request off the fieldwork floor, or on a completed audit', () => {
        swr.mockReturnValue({ data: list, isLoading: false, mutate: jest.fn() });
        const { unmount } = render(
            <AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly={false} mayDoFieldwork={false} checklistItems={[]} />,
        );
        expect(document.getElementById('new-audit-evidence-request-btn')).toBeNull();
        unmount();
        render(<AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly mayDoFieldwork checklistItems={[]} />);
        expect(document.getElementById('new-audit-evidence-request-btn')).toBeNull();
    });
});
