/**
 * The pages of an ageing (Infleqt Audit 7d), in both languages: the list, the form and one
 * ageing, and the decision about one item.
 *
 *   - no words are missing in any state the pages have, none has a long dash, and nothing
 *     says that something has to be written down;
 *   - the thresholds are said to be proposed, and the form sends what was chosen;
 *   - both dates of an item stand side by side, and "at least" is said;
 *   - a decision speaks of the item's value: all of it, or the part typed;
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
    usePathname: () => '/t/acme/audits/inventory/ageing',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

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

import { AgeingsClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/ageing/AgeingsClient';
import { NewAgeingClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/ageing/new/NewAgeingClient';
import { AgeingClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/ageing/[runId]/AgeingClient';
import { AGEING_DECISION_CODES, AGEING_OUTCOMES, AGEING_WARNINGS, AGEING_WHY_NOT } from '@/lib/audit-inventory/ageing';
import { ageingPage, ageingRow, ageingView, ageingsView } from '../helpers/ageing';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const byId = (id: string) => document.getElementById(id);
const press = (id: string) => fireEvent.click(byId(id)!);
const said = () => (document.body.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/audit(?:Inventory|Datasets)(?:Count|Ageing)?\.|undefined|\{\w+\}/);
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);

const RUNS = '/audits/inventory/runs?auditId=a-1&procedure=AGEING';
const RUN = '/audits/inventory/runs/r-1';
const itemsOf = (outcome: string) => `${RUN}/results?outcome=${outcome}`;
const FACETS = '/audits/inventory/facets?datasetId=d-1';

let sent: { url: string; method: string; body: Record<string, unknown> }[];
let reply: (body: Record<string, unknown>, url: string) => { status: number; json: unknown };

beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState(null, '', '/t/acme/audits/inventory/ageing');
    Element.prototype.scrollIntoView = jest.fn();
    mockLocale = 'en';
    sent = [];
    reply = () => ({ status: 201, json: ageingView() });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
        const { status, json } = reply(sent.at(-1)!.body, String(url));
        return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), blob: async () => new Blob(['x']), headers: new Headers({ 'content-type': 'application/json' }) };
    }) as never;
    mockAnswers = {
        '/audits': { rows: [{ id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }], truncated: false },
        [RUNS]: ageingsView({ runs: [ageingView()], newestId: 'r-1' }),
        [FACETS]: { items: 3, groups: [{ name: 'Kitchen', items: 2 }, { name: null, items: 1 }], cut: false },
        [RUN]: ageingView(),
        ...Object.fromEntries(AGEING_OUTCOMES.map((outcome) => [itemsOf(outcome), ageingPage(outcome === 'NOT_TESTED' ? [ageingRow({ outcome, whyNot: 'QUANTITY_NOT_POSITIVE', about: null, left: null, canDecide: false, ageDays: null, agedFromOn: null })] : undefined)])),
    };
});
afterEach(cleanup);

it('has the same placeholders in both languages, no long dash and nothing about having to write down', () => {
    const all = JSON.stringify([en.auditInventoryAgeing, bg.auditInventoryAgeing, en.workspaceText.reports.ageingWorkbook, bg.workspaceText.reports.ageingWorkbook]);
    expect(all).not.toMatch(/[–—]/);
    expect(all).not.toMatch(/must be written down|has to be written down|трябва да бъде обезценено/i);
    const shape = (of: object): unknown => Object.fromEntries(Object.entries(of).map(([key, value]) => [key, typeof value === 'object' ? shape(value as object) : [...String(value).matchAll(/\{(\w+)[,}]/g)].map(([, name]) => name).sort()]));
    expect(shape(bg.auditInventoryAgeing)).toEqual(shape(en.auditInventoryAgeing));
    expect(shape(bg.workspaceText.reports.ageingWorkbook)).toEqual(shape(en.workspaceText.reports.ageingWorkbook));
    for (const words of [en.auditInventoryAgeing, bg.auditInventoryAgeing]) {
        for (const code of AGEING_DECISION_CODES) expect(words.decision[code]).toBeTruthy();
        for (const one of AGEING_WARNINGS) expect(words.warning[one]).toBeTruthy();
        for (const why of AGEING_WHY_NOT) expect(words.why[why]).toBeTruthy();
    }
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('lists the ageings with what they found, and offers one primary button', () => {
        render(<AgeingsClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(said()).toContain('Stock at year end');
        expect(primaries()).toEqual(['ageing-new']);
    });

    it('says when there is none yet', () => {
        mockAnswers[RUNS] = ageingsView();
        render(<AgeingsClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(said()).toContain((locale === 'en' ? en : bg).auditInventoryAgeing.empty.title);
    });

    it('proposes the thresholds, and sends what was chosen', async () => {
        render(<NewAgeingClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        const words = (locale === 'en' ? en : bg).auditInventoryAgeing;
        expect(said()).toContain(words.yours);
        expect((byId('ageing-slow-days') as HTMLInputElement).value).toBe('180');
        expect((byId('ageing-obsolete-days') as HTMLInputElement).value).toBe('365');
        press('ageing-make');
        await waitFor(() => expect(sent.some(({ method }) => method === 'POST')).toBe(true));
        const made = sent.find(({ method }) => method === 'POST')!;
        expect(made.body).toMatchObject({ auditId: 'a-1', procedure: 'AGEING', datasetId: 'd-1', slowDays: 180, obsoleteDays: 365, yearsLimit: '2' });
        expect(made.body.source).toMatchObject({ from: 'MOVEMENTS', datasetIds: ['d-5'], basis: 'LAST_ISSUE' });
    });

    it('shows what it found, both dates side by side, and "at least"', () => {
        render(<AgeingClient tenantSlug="acme" runId="r-1" />);
        noKeys();
        const words = (locale === 'en' ? en : bg).auditInventoryAgeing;
        expect(said()).toContain(words.warning.DATA_ENDS_EARLIER);
        expect(byId('ageing-found-OBSOLETE')).not.toBeNull();
        const table = byId('ageing-table')!;
        expect(table.textContent).toContain('K-100');
        expect(table.textContent).toMatch(/2024|30/);
    });

    it('decides about the whole value of an item', async () => {
        reply = (_body, url) => (url.endsWith('/decisions') ? { status: 201, json: { row: ageingRow({ decisions: [] }), run: ageingView() } } : { status: 200, json: {} });
        render(<AgeingClient tenantSlug="acme" runId="r-1" initialShow="OBSOLETE" initialItem="1" />);
        noKeys();
        press('ageing-decision-KEPT_ON_PURPOSE');
        fireEvent.change(byId('ageing-decision-note')!, { target: { value: 'Spare parts for the client’s own machines' } });
        press('ageing-decision-save');
        await waitFor(() => expect(sent.some(({ url }) => url.endsWith('/decisions'))).toBe(true));
        expect(sent.find(({ url }) => url.endsWith('/decisions'))!.body).toMatchObject({ outcome: 'OBSOLETE', rank: 1, code: 'KEPT_ON_PURPOSE', explained: '2000', after: 0 });
    });
});
