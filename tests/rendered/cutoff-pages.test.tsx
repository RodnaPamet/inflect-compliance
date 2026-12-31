/**
 * The pages of a cut-off test (Infleqt Audit 7e), in both languages: the list, the form and
 * one test, a document's check and a document from the paper.
 *
 *   - no words are missing in any state the pages have, and none has a long dash;
 *   - the form proposes 7 days each side of the newest stock list's day and sends them;
 *   - the test says what it comes to, net and gross, and names what the count noted;
 *   - a check sends the day the goods moved, never the lines or the value;
 *   - a document from the paper is looked for first, and added when it is not there;
 *   - one button is the primary one.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory/cut-off',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
}));

let mockAnswers: Record<string, unknown>;
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const kept = new Map<string | null, (next?: unknown) => Promise<unknown>>();
    const mutateOf = (key: string | null) => {
        if (!kept.has(key)) kept.set(key, (next?: unknown) => {
            if (key && next !== undefined) mockAnswers[key] = typeof next === 'function' ? next(mockAnswers[key]) : next;
            return Promise.resolve(key ? mockAnswers[key] : undefined);
        });
        return kept.get(key)!;
    };
    return { useTenantSWR: (key: string | null) => ({ data: key ? mockAnswers[key] : undefined, error: undefined, mutate: mutateOf(key) }) };
});

import { CutoffTestsClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/cut-off/CutoffTestsClient';
import { NewCutoffClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/cut-off/new/NewCutoffClient';
import { CutoffClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/cut-off/[testId]/CutoffClient';
import { CUTOFF_OUTCOMES, CUTOFF_WARNINGS } from '@/lib/audit-inventory/cutoff';
import { cutoffCheck, cutoffDocument, cutoffPage, cutoffView, cutoffsView } from '../helpers/cutoff';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const byId = (id: string) => document.getElementById(id);
const press = (id: string) => fireEvent.click(byId(id)!);
const said = () => (document.body.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/audit(?:Inventory|Datasets)(?:Count|Cutoff)?\.|undefined|\{\w+\}/);
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);

const TESTS = '/audits/inventory/cut-off?auditId=a-1';
const TEST = '/audits/inventory/cut-off/t-1';
const DOCUMENTS = `${TEST}/documents`;

let sent: { url: string; method: string; body: Record<string, unknown> }[];
let reply: (body: Record<string, unknown>, url: string) => { status: number; json: unknown };

beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState(null, '', '/t/acme/audits/inventory/cut-off');
    Element.prototype.scrollIntoView = jest.fn();
    mockLocale = 'en';
    sent = [];
    reply = () => ({ status: 201, json: cutoffView() });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
        const { status, json } = reply(sent.at(-1)!.body, String(url));
        return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), headers: new Headers({ 'content-type': 'application/json' }) };
    }) as never;
    mockAnswers = {
        '/audits': { rows: [{ id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }], truncated: false },
        [TESTS]: cutoffsView({ tests: [{ id: 't-1', number: 1, datasetLabel: 'Movements around year end', periodEndOn: '2025-12-31', fromOn: '2025-12-24', toOn: '2026-01-07', documents: 6, checked: 5, errors: 5, net: '50', currency: 'EUR', setAside: false, conclusion: null, madeAt: '2026-01-12T09:00:00.000Z' }] }),
        [TEST]: cutoffView(),
        [DOCUMENTS]: cutoffPage(),
    };
});
afterEach(cleanup);

it('has the same placeholders in both languages, no long dash, and a word for every code', () => {
    const all = JSON.stringify([en.auditInventoryCutoff, bg.auditInventoryCutoff]);
    expect(all).not.toMatch(/[—]/);
    const shape = (of: object): unknown => Object.fromEntries(Object.entries(of).map(([key, value]) => [key, typeof value === 'object' ? shape(value as object) : [...String(value).matchAll(/\{(\w+)[,}]/g)].map(([, name]) => name).sort()]));
    expect(shape(bg.auditInventoryCutoff)).toEqual(shape(en.auditInventoryCutoff));
    for (const words of [en.auditInventoryCutoff, bg.auditInventoryCutoff]) {
        for (const outcome of CUTOFF_OUTCOMES) expect(words.outcome[outcome]).toBeTruthy();
        for (const one of CUTOFF_WARNINGS) expect(words.warning[one]).toBeTruthy();
    }
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    const words = () => (locale === 'en' ? en : bg).auditInventoryCutoff;
    beforeEach(() => {
        mockLocale = locale;
    });

    it('lists the tests with what they found, and offers one primary button', () => {
        render(<CutoffTestsClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(said()).toContain('Movements around year end');
        expect(primaries()).toEqual(['cutoff-new']);
    });

    it('says when there is none yet', () => {
        mockAnswers[TESTS] = cutoffsView();
        render(<CutoffTestsClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(said()).toContain(words().empty.title);
    });

    it('proposes 7 days each side of the newest list\u2019s day, and sends them', async () => {
        reply = () => ({ status: 201, json: cutoffView({ id: 't-2' }) });
        render(<NewCutoffClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(byId('cutoff-window')).not.toBeNull();
        expect(primaries()).toEqual(['cutoff-make']);
        press('cutoff-make');
        await waitFor(() => expect(sent.some(({ method }) => method === 'POST')).toBe(true));
        expect(sent.find(({ method }) => method === 'POST')!.body).toMatchObject({ auditId: 'a-1', datasetId: 'd-5', periodEndOn: '2025-12-31', daysBefore: 7, daysAfter: 7, countId: null });
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/audits/inventory/cut-off/t-2'));
    });

    it('says what the test comes to, the last documents at the count, the numbers missing, and the documents nobody booked', () => {
        render(<CutoffClient tenantSlug="acme" testId="t-1" />);
        noKeys();
        expect(byId('cutoff-found-correction')).not.toBeNull();
        expect(byId('cutoff-warning-LINES_WITHOUT_NUMBER')).not.toBeNull();
        expect(byId('cutoff-last-documents')!.textContent).toContain('R-102');
        expect(byId('cutoff-last-documents')!.textContent).toContain(words().last.notInFile);
        expect(byId('cutoff-missing-numbers')!.textContent).toContain('0103');
        expect(byId('cutoff-documents-table')!.textContent).toContain('1001');
        expect(byId('cutoff-not-booked')!.textContent).toContain('R-900');
        // Nothing is concluded yet, so writing a conclusion is the one primary step.
        expect(primaries()).toEqual(['cutoff-conclude']);
    });

    it('keeps its figures when the rows were removed, and says the documents can no longer be listed', () => {
        mockAnswers[TEST] = cutoffView({ documentsReadable: false, can: { record: false, review: false, setAside: true } });
        mockAnswers[DOCUMENTS] = { documents: [], nextAfter: null, unreadable: 'DATASET_LINES_REMOVED' };
        render(<CutoffClient tenantSlug="acme" testId="t-1" />);
        noKeys();
        expect(byId('cutoff-documents-unreadable')!.textContent).toContain(words().documents.unreadable.removed);
        expect(byId('cutoff-add-document')).toBeNull();
    });

    it('records the day the goods of a document moved, and nothing the file says of it', async () => {
        reply = (_body, url) => (url.endsWith('/checks') ? { status: 201, json: { check: cutoffCheck(), test: cutoffView() } } : { status: 200, json: {} });
        render(<CutoffClient tenantSlug="acme" testId="t-1" />);
        fireEvent.click([...byId('cutoff-documents-table')!.querySelectorAll('span')].find(({ textContent }) => textContent === '1001')!);
        await waitFor(() => expect(byId('cutoff-check-form')).not.toBeNull());
        noKeys();
        press('cutoff-check-save');
        expect(said()).toContain(words().refused.MOVED_ON_NEEDED);
        press('cutoff-check-not-produced');
        press('cutoff-check-save');
        await waitFor(() => expect(sent.some(({ url }) => url.endsWith('/checks'))).toBe(true));
        const body = sent.find(({ url }) => url.endsWith('/checks'))!.body;
        expect(body).toMatchObject({ docNo: '1001', flow: 'IN', bookedOn: '2025-12-31', movedOn: null, notProduced: true, after: 0 });
        expect(body).not.toHaveProperty('lineCount');
        expect(body).not.toHaveProperty('bookedValue');
    });

    it('looks for a document of the paper by its number, and adds it as not booked when the file has none', async () => {
        reply = (_body, url) => (url.includes('/document?') ? { status: 200, json: { documents: [], more: false } } : { status: 200, json: {} });
        render(<CutoffClient tenantSlug="acme" testId="t-1" />);
        press('cutoff-add-document');
        await waitFor(() => expect(byId('cutoff-paper-doc-no')).not.toBeNull());
        noKeys();
        fireEvent.change(byId('cutoff-paper-doc-no')!, { target: { value: 'R-900' } });
        press('cutoff-paper-look');
        await waitFor(() => expect(byId('cutoff-paper-not-found')).not.toBeNull());
        expect(sent.some(({ url }) => url.includes('/document?docNo=R-900&flow=IN'))).toBe(true);
        press('cutoff-paper-add');
        await waitFor(() => expect(byId('cutoff-check-amount')).not.toBeNull());
        expect(byId('cutoff-check-several')).toBeNull();
    });

    it('offers to look for a found document in the file', async () => {
        reply = (_body, url) => (url.includes('/document?') ? { status: 200, json: { documents: [cutoffDocument({ docNo: 'R-001', bookedOn: '2025-11-30', side: 'BEFORE' })], more: false } } : { status: 200, json: {} });
        render(<CutoffClient tenantSlug="acme" testId="t-1" />);
        press('cutoff-add-document');
        await waitFor(() => expect(byId('cutoff-paper-doc-no')).not.toBeNull());
        fireEvent.change(byId('cutoff-paper-doc-no')!, { target: { value: 'R-001' } });
        press('cutoff-paper-look');
        await waitFor(() => expect(byId('cutoff-paper-found')).not.toBeNull());
        noKeys();
    });
});
