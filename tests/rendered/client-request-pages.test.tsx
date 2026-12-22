/**
 * Infleqt Audit 3b (#6237) — the Client's request pages and the auditor's
 * "Provided by the client" list (owner decisions 61-66).
 *
 * The list reads the namespace's GET route once and is filtered in the page by
 * status, audit, overdue, whose requests and "Show accepted" (grouping: see
 * request-groups.test.tsx). The request page offers exactly
 * what the server's `actions` and each item's `canRemove` say: the upload and
 * link forms only while the request takes items, Submit only while it can be
 * submitted, Recall only while it can be recalled, Remove only on an item the
 * person may remove. A link is a link only when it is http(s).
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

/** Asks the router to forget the pages it keeps, so the figures and My Day are read again. */
const refresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/client',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

import { ClientRequestDetail } from '@/components/client/ClientRequestDetail';
import { ClientRequestsClient, filterClientRequests } from '@/components/client/ClientRequestsClient';
import { RequestItemList, safeHttpHref } from '@/components/evidence-requests/RequestItemList';
import type { ClientRequestDetail as Detail, ClientRequestRow } from '@/components/client/client-request-types';
import en from '../../messages/en.json';

const actions = (over: Partial<Detail['actions']> = {}): Detail['actions'] => ({
    LINK: false,
    SUBMIT: false,
    COMMENT: false,
    REASSIGN: false,
    RECALL: false,
    ...over,
});

function detail(over: Partial<Detail> = {}): Detail {
    return {
        id: 'r-1',
        number: 1,
        label: 'R-1',
        title: 'Leaver list',
        auditId: 'a-1',
        auditTitle: 'FY2026 audit',
        status: 'OPEN',
        dueDate: null,
        overdue: false,
        askedOfMe: true,
        description: 'The HR leaver list for Q4.',
        requestees: [{ id: 'me', name: 'Me', primary: true }],
        requesters: [{ id: 'aud', name: 'Ana Auditor', primary: true }],
        history: [],
        submittedAt: null,
        responseNote: null,
        returnReason: null,
        uploadLimits: { maxBytes: 50 * 1024 * 1024, acceptedTypes: ['application/pdf', 'text/csv', 'image/png'] },
        items: [
            {
                id: 'i-mine',
                kind: 'FILE',
                title: 'Leavers Q4',
                url: null,
                fileName: 'leavers.csv',
                sizeBytes: 2048,
                addedBy: { id: 'me', name: 'Me' },
                addedByMe: true,
                createdAt: '2026-12-01T00:00:00.000Z',
                accepted: false,
                canRemove: true,
            },
            {
                id: 'i-theirs',
                kind: 'LINK',
                title: 'HR share',
                url: 'https://share.example.test/s/1',
                fileName: null,
                sizeBytes: null,
                addedBy: { id: 'c', name: 'Colleague' },
                addedByMe: false,
                createdAt: '2026-12-01T00:00:00.000Z',
                accepted: false,
                canRemove: false,
            },
        ],
        actions: actions({ LINK: true, SUBMIT: true, COMMENT: true }),
        ...over,
    };
}

function serve(body: Detail) {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/comments')) {
            return { ok: true, status: 200, json: async () => ({ threads: [], truncated: false, canComment: body.actions.COMMENT }) } as unknown as Response;
        }
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
}

const t = en.clientRequests;

describe('the request page offers what the server takes', () => {
    it('an open request asked of me: upload, link, submit; Remove only on my own item', async () => {
        serve(detail());
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('Leavers Q4')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: t.upload })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: t.addLink })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: t.submit })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: t.recall })).toBeNull();
        expect(document.getElementById('client-request-items-remove-i-mine')).not.toBeNull();
        expect(document.getElementById('client-request-items-remove-i-theirs')).toBeNull();
        // The upload downloads through the namespace; the link opens with no opener.
        expect(screen.getByText('Leavers Q4').closest('a')?.getAttribute('href')).toBe(
            '/api/t/acme/client/requests/r-1/items/i-mine/download',
        );
        expect(screen.getByText('HR share').closest('a')?.getAttribute('rel')).toBe('noopener noreferrer');
    });

    it('a submitted request: Recall, and no upload, link or submit', async () => {
        serve(detail({ status: 'SUBMITTED', submittedAt: '2026-12-02T00:00:00.000Z', actions: actions({ COMMENT: true, RECALL: true }) }));
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        // Recall waits behind "More" (4Ub, decision 107).
        fireEvent.click(await screen.findByTestId('action-cluster-more'));
        await waitFor(() => expect(document.getElementById('client-request-recall')).toHaveTextContent(t.recall));
        expect(screen.queryByRole('button', { name: t.upload })).toBeNull();
        expect(screen.queryByRole('button', { name: t.submit })).toBeNull();
        // Going back after a step shows the figures and My Day as they are now (4UH).
        refresh.mockClear();
        fireEvent.click(document.getElementById('client-request-recall')!);
        await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    });

    it('an accepted request offers no step, and keeps no empty row for one (4UH)', async () => {
        serve(detail({ status: 'ACCEPTED', actions: actions({}) }));
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('Leavers Q4')).toBeInTheDocument();
        expect(screen.queryByTestId('page-header-actions')).toBeNull();
    });

    it('Submit is the header\'s step, and asks for a note in a dialog; with nothing provided it waits for one', async () => {
        serve(detail({ items: [] }));
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        fireEvent.click(await screen.findByRole('button', { name: t.submit }));
        const confirm = await waitFor(() => {
            const el = document.getElementById('client-request-submit-confirm');
            expect(el).not.toBeNull();
            return el as HTMLButtonElement;
        });
        expect(confirm.disabled).toBe(true);
        expect(document.getElementById('client-request-submit-empty')).not.toBeNull();
        fireEvent.change(document.getElementById('client-request-note')!, { target: { value: 'Nothing changed this year.' } });
        expect(confirm.disabled).toBe(false);
    });

    it('names who asks and who is asked, and keeps the discussion and the history in their own tabs', async () => {
        serve(
            detail({
                history: [
                    { step: 'OPENED', at: '2026-12-01T09:00:00.000Z', byUserId: 'aud', byName: 'Ana Auditor', note: null },
                    { step: 'RETURNED', at: '2026-12-03T09:00:00.000Z', byUserId: 'aud', byName: 'Ana Auditor', note: 'Wrong quarter' },
                ],
            }),
        );
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('Leavers Q4')).toBeInTheDocument();
        expect(document.getElementById('client-request-requesters')).toHaveTextContent('Ana Auditor');
        expect(document.getElementById('client-request-requestees')).toHaveTextContent('Me');
        expect(document.getElementById('client-request-timeline')).toBeNull();
        fireEvent.click(document.getElementById('client-request-tab-history')!);
        const steps = await waitFor(() => {
            const list = document.getElementById('client-request-timeline');
            expect(list).not.toBeNull();
            return list!;
        });
        expect(steps).toHaveTextContent(en.requestPage.stepBy.RETURNED.replace('{name}', 'Ana Auditor'));
        expect(steps).toHaveTextContent('Wrong quarter');
        expect(screen.queryByText('Leavers Q4')).toBeNull();
    });

    it('a returned request shows why it came back', async () => {
        serve(detail({ status: 'RETURNED', returnReason: 'October is missing.' }));
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('October is missing.')).toBeInTheDocument();
        expect(screen.getByText(t.returnedTitle)).toBeInTheDocument();
    });

    it('a request not shared with me reads as not found', async () => {
        global.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }) as unknown as Response) as unknown as typeof fetch;
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-x" />);
        await waitFor(() => expect(screen.getByText(t.notFound)).toBeInTheDocument());
    });
});

describe('the list page', () => {
    it('renders the namespace\'s rows in one table, with no tenant context of the product mounted', async () => {
        const list = {
            requests: [
                { id: 'r-1', number: 1, label: 'R-1', title: 'Leaver list', description: null, auditId: 'a', auditTitle: 'FY2026', status: 'OPEN', dueDate: null, overdue: false, askedOfMe: true },
            ],
            truncated: false,
        };
        const seen: string[] = [];
        global.fetch = jest.fn(async (input: RequestInfo | URL) => {
            seen.push(String(input));
            return { ok: true, status: 200, json: async () => list } as unknown as Response;
        }) as unknown as typeof fetch;
        render(<ClientRequestsClient tenantSlug="acme" />);
        expect((await screen.findAllByText('R-1 - Leaver list')).length).toBeGreaterThan(0);
        expect(screen.getAllByText(t.askedOfMe).length).toBeGreaterThan(0);
        // One read: the fetch depends on its URL, not on the translator's identity.
        await new Promise((r) => setTimeout(r, 50));
        expect(seen).toEqual(['/api/t/acme/client/requests']);
    });
});

describe('the list filters', () => {
    const rows: ClientRequestRow[] = [
        { id: '1', number: 1, label: 'R-1', title: 'Leavers', description: null, auditId: 'a', auditTitle: 'A', status: 'OPEN', dueDate: null, overdue: true, askedOfMe: true },
        { id: '2', number: 2, label: 'R-2', title: 'Joiners', description: 'Starters since July', auditId: 'b', auditTitle: 'B', status: 'SUBMITTED', dueDate: null, overdue: false, askedOfMe: false },
        { id: '3', number: 3, label: 'R-3', title: 'Bank letters', description: null, auditId: 'a', auditTitle: 'A', status: 'ACCEPTED', dueDate: null, overdue: false, askedOfMe: true },
    ];
    const ids = (out: ClientRequestRow[]) => out.map((r) => r.id);
    const team = { view: 'TEAM' as const, showFinished: true };
    it('by status, audit, overdue and text, the description included', () => {
        expect(ids(filterClientRequests(rows, { status: ['SUBMITTED'] }, '', team))).toEqual(['2']);
        expect(ids(filterClientRequests(rows, { audit: ['a'] }, '', team))).toEqual(['1', '3']);
        expect(ids(filterClientRequests(rows, { overdue: ['OVERDUE'] }, '', team))).toEqual(['1']);
        expect(ids(filterClientRequests(rows, {}, 'join', team))).toEqual(['2']);
        expect(ids(filterClientRequests(rows, {}, 'starters', team))).toEqual(['2']);
    });
    it('"My requests" keeps the ones asked of me', () => {
        expect(ids(filterClientRequests(rows, {}, '', { view: 'MINE', showFinished: true }))).toEqual(['1', '3']);
    });
    it('leaves accepted ones out until "Show accepted", unless the status filter names them', () => {
        expect(ids(filterClientRequests(rows, {}, '', { view: 'TEAM', showFinished: false }))).toEqual(['1', '2']);
        expect(ids(filterClientRequests(rows, { status: ['ACCEPTED'] }, '', { view: 'TEAM', showFinished: false }))).toEqual(['3']);
    });
});

describe('the shared item list', () => {
    it('links only an http(s) address, and shows any address as text', () => {
        render(
            <RequestItemList
                idPrefix="x"
                downloadHref={() => '/d'}
                items={[
                    {
                        id: 'bad',
                        kind: 'LINK',
                        title: 'Odd link',
                        url: 'javascript:alert(1)',
                        fileName: null,
                        sizeBytes: null,
                        addedBy: { id: 'c', name: null },
                        createdAt: '2026-12-01T00:00:00.000Z',
                        accepted: true,
                    },
                ]}
            />,
        );
        expect(screen.getByText('Odd link').closest('a')).toBeNull();
        expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument();
        expect(screen.getByText(en.requestItems.accepted)).toBeInTheDocument();
        expect(safeHttpHref('https://a.test/x')).toBe('https://a.test/x');
        expect(safeHttpHref('data:text/html,x')).toBeNull();
    });
});
