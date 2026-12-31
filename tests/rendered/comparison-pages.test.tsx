/**
 * The pages of a count brought to another day (Infleqt Audit 7e), in both languages: the
 * list, the form and one comparison, and the decision about one line.
 *
 *   - no words are missing in any state the pages have, and none has a long dash;
 *   - the form proposes the count's own list and the files that reach the days between,
 *     leaves nothing out unless ticked, and sends what was chosen;
 *   - a line says how it was brought to the list's day;
 *   - the drawn lines that keep the whole from being said are named;
 *   - a decision speaks of the difference in quantity: all of it, or the part typed;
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
    usePathname: () => '/t/acme/audits/inventory/comparison',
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

import { ComparisonsClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/comparison/ComparisonsClient';
import { NewComparisonClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/comparison/new/NewComparisonClient';
import { ComparisonClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/comparison/[runId]/ComparisonClient';
import { COMPARED_BY, COMPARISON_DECISION_CODES, COMPARISON_OUTCOMES, COMPARISON_WARNINGS, COMPARISON_WHY_NOT } from '@/lib/audit-inventory/count-comparison';
import { comparisonPage, comparisonRow, comparisonView, comparisonsView } from '../helpers/comparison';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const byId = (id: string) => document.getElementById(id);
const press = (id: string) => fireEvent.click(byId(id)!);
const said = () => (document.body.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/audit(?:Inventory|Datasets)(?:Count|Comparison)?\.|undefined|\{\w+\}/);
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);

const RUNS = '/audits/inventory/runs?auditId=a-1&procedure=COUNT_COMPARISON';
const RUN = '/audits/inventory/runs/r-1';
const linesOf = (outcome: string) => `${RUN}/results?outcome=${outcome}`;

let sent: { url: string; method: string; body: Record<string, unknown> }[];
let reply: (body: Record<string, unknown>, url: string) => { status: number; json: unknown };

beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState(null, '', '/t/acme/audits/inventory/comparison');
    Element.prototype.scrollIntoView = jest.fn();
    mockLocale = 'en';
    sent = [];
    reply = () => ({ status: 201, json: comparisonView() });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
        const { status, json } = reply(sent.at(-1)!.body, String(url));
        return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), blob: async () => new Blob(['x']), headers: new Headers({ 'content-type': 'application/json' }) };
    }) as never;
    mockAnswers = {
        '/audits': { rows: [{ id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }], truncated: false },
        [RUNS]: comparisonsView({ runs: [comparisonView()] }),
        [RUN]: comparisonView(),
        ...Object.fromEntries(
            COMPARISON_OUTCOMES.map((outcome) => [
                linesOf(outcome),
                comparisonPage(outcome === 'NOT_COMPARED' ? [comparisonRow({ outcome, code: 'K-300', whyNot: 'PARTS_ON_DIFFERENT_DAYS', adjusted: null, edgeOn: null, moved: null, atListDay: null, difference: null, differenceValue: null, comparedBy: null, about: null, left: null, canDecide: false })] : undefined),
            ]),
        ),
    };
});
afterEach(cleanup);

it('has the same placeholders in both languages, no long dash, and a word for every code', () => {
    const all = JSON.stringify([en.auditInventoryComparison, bg.auditInventoryComparison, en.workspaceText.reports.comparisonWorkbook, bg.workspaceText.reports.comparisonWorkbook]);
    expect(all).not.toMatch(/[–—]/);
    const shape = (of: object): unknown => Object.fromEntries(Object.entries(of).map(([key, value]) => [key, typeof value === 'object' ? shape(value as object) : [...String(value).matchAll(/\{(\w+)[,}]/g)].map(([, name]) => name).sort()]));
    expect(shape(bg.auditInventoryComparison)).toEqual(shape(en.auditInventoryComparison));
    expect(shape(bg.workspaceText.reports.comparisonWorkbook)).toEqual(shape(en.workspaceText.reports.comparisonWorkbook));
    for (const words of [en.auditInventoryComparison, bg.auditInventoryComparison]) {
        for (const code of COMPARISON_DECISION_CODES) expect(words.decision[code] && words.decisionHint[code]).toBeTruthy();
        for (const one of COMPARISON_WARNINGS) expect(words.warning[one]).toBeTruthy();
        for (const why of COMPARISON_WHY_NOT) expect(words.why[why]).toBeTruthy();
        for (const by of COMPARED_BY) expect(words.by[by]).toBeTruthy();
        for (const outcome of COMPARISON_OUTCOMES) expect(words.outcome[outcome] && words.lines.none[outcome]).toBeTruthy();
    }
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    const words = () => (locale === 'en' ? en : bg).auditInventoryComparison;
    beforeEach(() => {
        mockLocale = locale;
    });

    it('lists the comparisons with what they found, and offers one primary button', () => {
        render(<ComparisonsClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(said()).toContain('Stock at year end');
        expect(said()).toContain('Main warehouse');
        expect(primaries()).toEqual(['comparison-new']);
    });

    it('says when there is none yet', () => {
        mockAnswers[RUNS] = comparisonsView();
        render(<ComparisonsClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(said()).toContain(words().empty.title);
    });

    it('proposes the count\u2019s own list and the files of the days between, leaves nothing out unticked, and sends what was chosen', async () => {
        render(<NewComparisonClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(byId('comparison-days')).not.toBeNull();
        expect((byId('comparison-file-d-5') as HTMLElement).getAttribute('data-state') ?? (byId('comparison-file-d-5') as HTMLInputElement).getAttribute('aria-checked')).toMatch(/checked|true/);
        expect(primaries()).toEqual(['comparison-make']);
        press('comparison-make');
        await waitFor(() => expect(sent.some(({ method }) => method === 'POST')).toBe(true));
        expect(sent.find(({ method }) => method === 'POST')!.body).toMatchObject({ auditId: 'a-1', procedure: 'COUNT_COMPARISON', countId: 'c-1', datasetId: 'd-1', movements: ['d-5'], leftOut: [] });
    });

    it('shows what it found, how a line was brought to the list\u2019s day, and names what keeps the whole from being said', () => {
        render(<ComparisonClient tenantSlug="acme" runId="r-1" />);
        noKeys();
        expect(byId('comparison-found-SHORTAGE')).not.toBeNull();
        expect(byId('comparison-warning-FIRST_DAY_RECEIPTS')).not.toBeNull();
        expect(byId('comparison-left-out')).not.toBeNull();
        expect(byId('comparison-table')!.textContent).toContain('K-100');
        expect(byId('comparison-says-another-list')).not.toBeNull();
    });

    it('names the drawn lines not compared when the list is the count\u2019s own', () => {
        mockAnswers[RUN] = comparisonView({ projection: { why: 'COUNT_NEEDS_COMPARISON', lines: { all: 12, toCount: 0, notComparable: 1, notCounted: 0, checkedOtherwise: 0, saidOtherwise: 0 }, notDrawnFrom: null, before: null, after: null }, draw: { method: 'VALUE', certainty: 95, tolerable: '5000' } });
        render(<ComparisonClient tenantSlug="acme" runId="r-1" />);
        noKeys();
        expect(byId('comparison-says-lines')!.textContent).toContain('K-300');
        expect(byId('comparison-says-lines')!.textContent).toContain(words().why.PARTS_ON_DIFFERENT_DAYS);
    });

    it('says when something was recorded in the count since', () => {
        mockAnswers[RUN] = comparisonView({ madeBeforeLastChange: true });
        render(<ComparisonClient tenantSlug="acme" runId="r-1" />);
        noKeys();
        expect(byId('comparison-count-changed')!.textContent).toContain(words().result.countChanged);
    });

    it('decides about the whole difference of a line, or a part of it', async () => {
        reply = (_body, url) => (url.endsWith('/decisions') ? { status: 201, json: { row: comparisonRow(), run: comparisonView() } } : { status: 200, json: {} });
        render(<ComparisonClient tenantSlug="acme" runId="r-1" initialShow="SHORTAGE" initialItem="1" />);
        noKeys();
        expect(byId('comparison-line-rolled')!.textContent).toContain(words().by.PLACE);
        press('comparison-decision-GOODS_IN_TRANSIT');
        fireEvent.change(byId('comparison-decision-note')!, { target: { value: 'Delivery note 4411 of 2 January' } });
        press('comparison-decision-save');
        await waitFor(() => expect(sent.some(({ url }) => url.endsWith('/decisions'))).toBe(true));
        expect(sent.find(({ url }) => url.endsWith('/decisions'))!.body).toMatchObject({ outcome: 'SHORTAGE', rank: 1, code: 'GOODS_IN_TRANSIT', explained: '-5', after: 0 });
    });
});
