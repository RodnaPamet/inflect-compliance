/**
 * Infleqt Audit 4UH (#6460): a list of requests is read again each time it opens.
 *
 * The browser test found it: a request made within five seconds of leaving the
 * list was missing from the list its writer came back to, until they left the
 * tab and returned. The shared hook answers from what it read in that window.
 * So this suite runs the REAL hook over a real SWR cache; the others replace it.
 *
 *   - the workspace's list, an audit's own list and the picker of related
 *     requests each ask the server again when they open, and show the answer;
 *   - what changes a request asks the router to forget the pages it keeps, so
 *     My Day and the client's figures are not half a minute behind the list.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';

const refresh = jest.fn();
const push = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push, replace: jest.fn(), back: jest.fn(), refresh, prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => push }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    useStoredEdition: () => 'AUDIT',
}));

import { RequestsClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';
import { RequestDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/RequestDetailClient';
import { AuditRequestsPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/AuditRequestsPanel';
import { RequestRelatedPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestRelatedPanel';

const API = '/api/t/acme/audits/evidence-requests';
const person = (id: string, name: string) => ({ id, name, primary: true });
const row = (id: string, title: string, over: Record<string, unknown> = {}) => ({
    id,
    number: Number(id.slice(2)),
    label: `R-${id.slice(2)}`,
    title,
    description: null,
    status: 'OPEN',
    auditId: 'a-1',
    auditTitle: 'FY2026',
    checklistItem: null,
    control: null,
    dueDate: null,
    clientAddress: null,
    requesters: [person('auditor-1', 'Ana')],
    requestees: [person('client-1', 'Boris')],
    evidence: [],
    clientItems: [],
    tags: [],
    templates: [],
    firmFields: [],
    lastReturnReason: null,
    openedAt: '2026-12-20T08:00:00.000Z',
    submittedAt: null,
    acceptedAt: null,
    createdAt: '2026-12-19T08:00:00.000Z',
    updatedAt: '2026-12-20T08:00:00.000Z',
    actions: { edit: true, transitions: ['CANCEL'], linkEvidence: false, unlinkEvidence: false },
    ...over,
});

/** What the server holds, and how often each address was read. */
let held: Array<ReturnType<typeof row>>;
const reads: string[] = [];
beforeEach(() => {
    held = [row('r-1', 'Joiner list')];
    reads.length = 0;
    refresh.mockClear();
    push.mockClear();
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const answer = (body: unknown, status = 200) =>
            ({ ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body) }) as Response;
        if ((init?.method ?? 'GET') !== 'GET') return answer({ ...held[0], status: 'CANCELLED', actions: { ...held[0].actions, transitions: [] } });
        reads.push(url);
        if (url === `${API}/r-1/related`) return answer({ related: [], editable: true, cap: 20 });
        if (url === `${API}/r-1`) return answer(held[0]);
        if (url === API || url.startsWith(`${API}?`)) return answer({ requests: [...held], truncated: false });
        return answer({ rows: [], tags: [], fields: [] });
    }) as unknown as typeof fetch;
});
afterEach(cleanup);

/**
 * One browser tab: one cache for the whole test, with a page inside it that
 * changes. The cache's owner stays mounted; unmounting it would forget what was
 * read a moment ago, which is the very thing under test.
 */
function openTab() {
    const cache = new Map();
    const config = { provider: () => cache };
    const tab = (ui: React.ReactNode) => <SWRConfig value={config}>{ui}</SWRConfig>;
    const view = render(tab(null));
    return { show: (ui: React.ReactNode) => view.rerender(tab(ui)), leave: () => view.rerender(tab(null)) };
}
const listReads = (url: string) => reads.filter((r) => r === url).length;

describe('a request made a moment ago is in the list gone back to', () => {
    it.each([
        ['the workspace’s list', API, () => <RequestsClient tenantSlug="acme" startOnMine={false} />],
        ['an audit’s own list', `${API}?auditId=a-1`, () => <AuditRequestsPanel tenantSlug="acme" auditId="a-1" mayDoFieldwork readOnly={false} />],
    ])('%s', async (_name, url, screenOf) => {
        const tab = openTab();
        tab.show(screenOf());
        expect((await screen.findAllByText(/Joiner list/)).length).toBeGreaterThan(0);
        expect(listReads(url)).toBe(1);
        tab.leave();

        held = [...held, row('r-2', 'Leaver list')];
        tab.show(screenOf());
        // What was read before shows at once; the new request follows it, inside the five seconds.
        expect(screen.getAllByText(/Joiner list/).length).toBeGreaterThan(0);
        expect((await screen.findAllByText(/Leaver list/)).length).toBeGreaterThan(0);
        expect(listReads(url)).toBe(2);
    });

    it('and in the picker of related requests, which read the same list', async () => {
        const tab = openTab();
        tab.show(<RequestsClient tenantSlug="acme" startOnMine={false} />);
        await screen.findAllByText(/Joiner list/);
        tab.leave();
        held = [...held, row('r-2', 'Leaver list')];
        tab.show(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        await waitFor(() => expect(listReads(API)).toBe(2));
    });
});

it('changing a request forgets the pages kept from before, so My Day agrees with the list', async () => {
    openTab().show(<RequestDetailClient tenantSlug="acme" requestId="r-1" />);
    await screen.findAllByText(/Joiner list/);
    expect(refresh).not.toHaveBeenCalled();

    const more = document.querySelector<HTMLElement>('[data-testid="action-cluster-more"]');
    if (more) fireEvent.click(more);
    await act(async () => fireEvent.click(document.getElementById('evidence-request-cancel')!));
    const confirm = await waitFor(() => {
        const button = document.querySelector<HTMLElement>('[data-modal-confirm]');
        expect(button).not.toBeNull();
        return button!;
    });
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(confirm));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(within(document.body).getAllByText(/Joiner list/).length).toBeGreaterThan(0);
});
