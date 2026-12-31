/**
 * Raising a finding or asking the client from what the inventory work found (Infleqt
 * Audit 7f), in both languages, on one valuation's page and on the way back.
 *
 *   - no words are missing, none has a long dash, and Bulgarian takes the same values;
 *   - the rows are chosen in the table and raised as one act; the title names what was
 *     found and how many, never an item; the items are in the description;
 *   - how serious a finding is, is never chosen for the person;
 *   - a request is a draft whose form opens next;
 *   - what was raised before is marked, and is not raised again of the same kind;
 *   - a refusal stands in the window, and sending again goes with the same key;
 *   - a viewer who may not raise chooses nothing;
 *   - the way back lists the calculation, and is read only in the audit edition.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
let mockEdition: 'AUDIT' | 'COMPLIANCE' = 'AUDIT';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory/valuation/r-1',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
    useStoredEdition: () => mockEdition,
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

let mockAnswers: Record<string, unknown>;
const mockAsked: Array<string | null> = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const kept = new Map<string | null, () => Promise<unknown>>();
    return {
        useTenantSWR: (key: string | null) => {
            mockAsked.push(key);
            if (!kept.has(key)) kept.set(key, () => Promise.resolve(key ? mockAnswers[key] : undefined));
            return { data: key ? mockAnswers[key] : undefined, error: undefined, mutate: kept.get(key)! };
        },
    };
});

import { ValuationClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/valuation/[runId]/ValuationClient';
import { useFromInventory } from '@/components/audits/FromInventory';
import type { FollowUpsView, FollowUpView } from '@/app-layer/usecases/audit-inventory-follow-ups';
import type { RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { resultsPage, runView, runsView } from '../helpers/valuation';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const words = () => (mockLocale === 'en' ? en : bg).auditInventoryExceptionLinks;
const valuationWords = () => (mockLocale === 'en' ? en : bg).auditInventoryValuation;
const common = () => (mockLocale === 'en' ? en : bg).common;
const byId = (id: string) => document.getElementById(id);
const textOf = (el: Element | null) => (el?.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
const valueOf = (id: string) => (byId(id) as HTMLInputElement | HTMLTextAreaElement).value;
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/auditInventory(?:ExceptionLinks|Valuation)?\.|undefined|\{\w+\}/);

const RUN = '/audits/inventory/runs/r-1';
const RAISED = '/audits/inventory/follow-ups?auditId=a-1';
const itemsOf = (outcome: string) => `${RUN}/results?outcome=${outcome}`;

let sent: { url: string; method: string; body: Record<string, unknown> }[];
let reply: (body: Record<string, unknown>) => { status: number; json: unknown };
const refuse = (reason: string) => ({ status: 409, json: { error: { message: 'an English sentence', details: { reason } } } });
const raisedBefore = (over: Partial<FollowUpView> = {}): FollowUpView => ({
    id: 'f-1', source: 'RESULT', countId: null, lineId: null, runId: 'r-1', outcome: 'ABOVE_SELLING_PRICE', rank: 1, datasetId: null, itemCode: 'K-100', balanceId: null, testId: null, docNo: null, flow: null, bookedOn: null, kind: 'FINDING',
    findingId: 'fi-1', requestId: null, requestNumber: null, live: true, createdAt: '2026-12-31T09:00:00.000Z', ...over,
});

beforeEach(() => {
    jest.clearAllMocks();
    mockAsked.length = 0;
    window.history.replaceState(null, '', '/t/acme/audits/inventory/valuation/r-1');
    Element.prototype.scrollIntoView = jest.fn();
    mockLocale = 'en';
    mockEdition = 'AUDIT';
    sent = [];
    reply = (body) => ({ status: 201, json: { kind: body.kind, findingId: body.kind === 'FINDING' ? 'fi-9' : null, requestId: body.kind === 'REQUEST' ? 'rq-9' : null, requestNumber: body.kind === 'REQUEST' ? 7 : null, raised: 2, replayed: false } });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
        const { status, json } = reply(sent.at(-1)!.body);
        return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), headers: new Headers({ 'content-type': 'application/json' }) };
    }) as never;
    mockAnswers = {
        [RUN]: runView(),
        '/audits/inventory/runs?auditId=a-1&procedure=VALUATION': runsView(),
        [itemsOf('ABOVE_SELLING_PRICE')]: resultsPage(),
        [RAISED]: { followUps: [], sources: [], truncated: false } satisfies FollowUpsView,
    };
});
afterEach(cleanup);

const open = (over: Partial<RunView> = {}) => {
    mockAnswers[RUN] = runView(over);
    return render(<ValuationClient tenantSlug="acme" runId="r-1" />);
};
const choose = (...ranks: number[]) => {
    const boxes = screen.getAllByRole('checkbox', { name: common().table.selectRow });
    for (const rank of ranks) fireEvent.click(boxes[rank - 1]!);
};
const pressAct = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const postsOf = () => sent.filter(({ method, url }) => method === 'POST' && url.endsWith('/audits/inventory/follow-ups'));

it('has no long dash in either language, and the same values in both', () => {
    const all = JSON.stringify([en.auditInventoryExceptionLinks, bg.auditInventoryExceptionLinks]);
    expect(all).not.toMatch(/[–—]/);
    const shape = (of: object): unknown => Object.fromEntries(Object.entries(of).map(([key, value]) => [key, typeof value === 'object' ? shape(value as object) : [...String(value).matchAll(/\{(\w+)[,}]/g)].map(([, name]) => name).sort()]));
    expect(shape(bg.auditInventoryExceptionLinks)).toEqual(shape(en.auditInventoryExceptionLinks));
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('raises the chosen rows as one finding, naming no item in its title, and asks how serious it is', async () => {
        open();
        choose(1, 2);
        pressAct(words().raiseFinding);
        const title = valueOf('inventory-follow-up-title');
        expect(title).toContain(valuationWords().outcome.ABOVE_SELLING_PRICE);
        expect(title).not.toMatch(/K-100|K-200|Copper kettle/);
        expect(valueOf('inventory-follow-up-description')).toMatch(/Copper kettle \(K-100\)[^\n]*\n[^\n]*K-200/);
        noKeys();

        fireEvent.click(byId('inventory-follow-up-save')!);
        expect(textOf(document.body)).toContain(words().need.severity);
        expect(postsOf()).toHaveLength(0);

        fireEvent.click(byId('inventory-follow-up-severity')!);
        fireEvent.click(await screen.findByRole('option', { name: (locale === 'en' ? en : bg).findings.severityOptions.HIGH }));
        fireEvent.click(byId('inventory-follow-up-save')!);
        await waitFor(() => expect(postsOf()).toHaveLength(1));
        expect(postsOf()[0]!.body).toMatchObject({ source: 'RESULT', runId: 'r-1', rows: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 1 }, { outcome: 'ABOVE_SELLING_PRICE', rank: 2 }], kind: 'FINDING', severity: 'HIGH', type: 'OBSERVATION' });
        expect(typeof postsOf()[0]!.body.commandKey).toBe('string');
        await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
        expect(mockPush).not.toHaveBeenCalled();
    });

    it('asks the client in a draft request whose form opens next', async () => {
        open();
        choose(2);
        pressAct(words().askClient);
        expect(byId('inventory-follow-up-severity')).toBeNull();
        expect(valueOf('inventory-follow-up-description')).toContain('K-200');
        fireEvent.click(byId('inventory-follow-up-save')!);
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/audits/requests/rq-9/edit'));
        expect(postsOf()[0]!.body).toMatchObject({ kind: 'REQUEST', severity: null, rows: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 2 }] });
    });

    it('marks what was raised before, and does not raise it again of the same kind', () => {
        mockAnswers[RAISED] = { followUps: [raisedBefore()], sources: [], truncated: false };
        open();
        const marked = screen.getByRole('link', { name: words().raised.FINDING });
        expect(marked.getAttribute('href')).toBe('/t/acme/findings?finding=fi-1');
        choose(1);
        pressAct(words().raiseFinding);
        expect(mockToast.error).toHaveBeenCalledWith(words().nothingToRaise);
        expect(byId('inventory-follow-up-form')).toBeNull();
        // The client may still be asked about it.
        pressAct(words().askClient);
        expect(byId('inventory-follow-up-form')).not.toBeNull();
    });

    it('shows a refusal in the window and sends again with the same key', async () => {
        reply = () => refuse('ALREADY_RAISED');
        open();
        choose(1);
        pressAct(words().askClient);
        fireEvent.click(byId('inventory-follow-up-save')!);
        await waitFor(() => expect(textOf(byId('inventory-follow-up-error'))).toBe(words().refused.ALREADY_RAISED));
        fireEvent.click(byId('inventory-follow-up-save')!);
        await waitFor(() => expect(postsOf()).toHaveLength(2));
        expect(postsOf()[1]!.body.commandKey).toBe(postsOf()[0]!.body.commandKey);
        expect(within(document.body).queryByText(/an English sentence/)).toBeNull();
    });

    it('lets nothing be chosen by a viewer who may not raise', () => {
        open({ can: { record: false, review: false, export: true } });
        expect(screen.queryAllByRole('checkbox', { name: common().table.selectRow })).toHaveLength(0);
    });

    it('leads back from a finding to the calculation it was raised from', () => {
        mockAnswers['/audits/inventory/follow-ups?findingId=fi-1'] = {
            followUps: [raisedBefore(), raisedBefore({ id: 'f-2', rank: 2 })],
            sources: [{ kind: 'RUN', id: 'r-1', auditId: 'a-1', number: 3, procedure: 'VALUATION', label: null, deleted: false }],
            truncated: false,
        } satisfies FollowUpsView;
        function Back() {
            return <>{useFromInventory({ findingId: 'fi-1' })?.content}</>;
        }
        render(<Back />);
        const link = screen.getByRole('link', { name: words().back.VALUATION.replace('{number}', '3') });
        expect(link.getAttribute('href')).toBe('/t/acme/audits/inventory/valuation/r-1');
        expect(textOf(byId('from-inventory'))).toContain('(2)');
        noKeys();
    });
});

it('reads nothing of inventory on a finding in a Compliance workspace', () => {
    mockEdition = 'COMPLIANCE';
    function Back() {
        return <>{useFromInventory({ findingId: 'fi-1' })?.content}</>;
    }
    render(<Back />);
    expect(mockAsked.filter((key) => key?.includes('follow-ups'))).toEqual([]);
    expect(byId('from-inventory')).toBeNull();
});
