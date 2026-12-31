/**
 * The pages of a valuation (Infleqt Audit 7c), in both languages: the list, the form and
 * one valuation, and what the inventory register says of it.
 *
 *   - no words are missing in any state the pages have, none has a long dash, and nothing
 *     says that something has to be written down;
 *   - what is proposed is said to be proposed; the costs of selling, the discount, the VAT
 *     rate and whether a cost includes VAT are never filled in;
 *   - a refusal stands beside the answer it is about, and what was typed stays;
 *   - "tested" stands beside "really sold", and nothing tested never reads as no problem;
 *   - every figure of an item is shown one step at a time;
 *   - a colleague's decision or conclusion is read before one's own is saved;
 *   - one button is the primary one.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory/valuation',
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
const mockSaveBlob = jest.fn();
jest.mock('@/lib/save-blob', () => ({ saveBlob: (...said: unknown[]) => mockSaveBlob(...said) }));

let mockAnswers: Record<string, unknown>;
/** What the server would say when it is asked again. */
let mockNow: Record<string, unknown>;
let mockFailing: string | null;
let mockPaint: (() => void) | null = null;
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    // The same function for a key every time, as the real hook has it: the pages list it among what they depend on.
    const kept = new Map<string | null, (next?: unknown) => Promise<unknown>>();
    const mutateOf = (key: string | null) => {
        if (!kept.has(key)) {
            kept.set(key, (next?: unknown) => {
                if (key) mockAnswers[key] = typeof next === 'function' ? (next(mockAnswers[key]) ?? mockAnswers[key]) : (next ?? mockNow[key] ?? mockAnswers[key]);
                mockPaint?.();
                return Promise.resolve(key ? mockAnswers[key] : undefined);
            });
        }
        return kept.get(key)!;
    };
    return { useTenantSWR: (key: string | null) => ({ data: key ? mockAnswers[key] : undefined, error: key !== null && key === mockFailing ? new Error('no answer') : undefined, mutate: mutateOf(key) }) };
});

import { ValuationsClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/valuation/ValuationsClient';
import { NewValuationClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/valuation/new/NewValuationClient';
import { ValuationClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/valuation/[runId]/ValuationClient';
import { ItemValuations } from '@/app/t/[tenantSlug]/(app)/audits/inventory/valuation/_components/ItemValuations';
import { ListValuation } from '@/app/t/[tenantSlug]/(app)/audits/inventory/valuation/_components/ListValuation';
import type { ResultRow, ResultsPageView, RunSummary, RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { RUN_SET_ASIDE_CODES, VALUATION_DECISION_CODES } from '@/lib/audit-inventory/runs';
import { PURCHASE_WHY_NOT, SELLING_WHY_NOT, VALUATION_OUTCOMES, VALUATION_SIGNS, VALUATION_WARNINGS, type ValuationFigures } from '@/lib/audit-inventory/valuation';
import { NOTHING, figuresThen, resultRow, resultsPage, runDecision, runView, runsView } from '../helpers/valuation';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const words = () => (mockLocale === 'en' ? en : bg).auditInventoryValuation;
const countWords = () => (mockLocale === 'en' ? en : bg).auditInventoryCount;
const byId = (id: string) => document.getElementById(id);
const press = (id: string) => fireEvent.click(byId(id)!);
const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
const textOf = (el: Element | null) => (el?.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
const said = () => textOf(document.body);
/** A word that is not there is shown as the way to it. */
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/audit(?:Inventory|Datasets)(?:Count|Valuation)?\.|undefined|\{\w+\}/);
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);
const either = (en_: string, bg_: string) => (mockLocale === 'en' ? en_ : bg_);

const RUNS = '/audits/inventory/runs?auditId=a-1&procedure=VALUATION';
const RUN = '/audits/inventory/runs/r-1';
const itemsOf = (outcome: string, after?: string, decided?: 'yes' | 'no') => `${RUN}/results?outcome=${outcome}${decided ? `&decided=${decided}` : ''}${after ? `&after=${after}` : ''}`;
const FACETS = '/audits/inventory/facets?datasetId=d-1';

let sent: { url: string; method: string; body: Record<string, unknown> }[];
let reply: (body: Record<string, unknown>, url: string) => { status: number; json: unknown };
const refuse = (reason: string, more: object = {}, status = 409) => ({ status, json: { error: { message: 'an English sentence', details: { reason, ...more } } } });

beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/t/acme/audits/inventory/valuation');
    Element.prototype.scrollIntoView = jest.fn();
    mockLocale = 'en';
    mockFailing = null;
    mockNow = {};
    sent = [];
    reply = () => ({ status: 201, json: runView() });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
        const { status, json } = reply(sent.at(-1)!.body, String(url));
        return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), blob: async () => new Blob(['x']), headers: new Headers({ 'content-type': 'application/json', 'content-disposition': 'attachment; filename="valuation-2.xlsx"' }) };
    }) as never;
    mockAnswers = {
        '/audits': { rows: [{ id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }], truncated: false },
        [RUNS]: runsView(),
        [FACETS]: { items: 3, groups: [{ name: 'Kitchen', items: 2 }, { name: null, items: 1 }], cut: false },
        [RUN]: runView(),
        [itemsOf('ABOVE_SELLING_PRICE')]: resultsPage(),
        [itemsOf('ABOVE_LAST_PURCHASE')]: resultsPage([resultRow({ outcome: 'ABOVE_LAST_PURCHASE', about: '200', left: '200' })]),
        [itemsOf('DOES_NOT_MULTIPLY')]: resultsPage([resultRow({ outcome: 'DOES_NOT_MULTIPLY', about: '-30', left: '-30', multiplied: '-30', rowsCompared: 1, rowsQuantity: '100', rowsUnitCost: '20.3', rowsMultiplied: '2030', rowsAmount: '2000', rowsApart: '30' })]),
        [itemsOf('NOT_TESTED')]: resultsPage([resultRow({ outcome: 'NOT_TESTED', about: null, left: null, canDecide: false, sellingWhyNot: 'NOT_IN_PRICES', purchaseWhyNot: 'NOT_IN_PURCHASES', realisable: null, realisableEach: null, excess: null, netPrice: null, priceOn: null, purchaseCost: null, purchaseOn: null, purchaseExcess: null, priceInFile: null, costInFile: null, costPieces: null })]),
        [itemsOf('MARKED')]: resultsPage([resultRow({ outcome: 'MARKED', about: null, left: null, canDecide: false, signs: ['ROWS_EVEN_OUT'], multiplied: '0', rowsCompared: 2, rowsQuantity: '100', rowsMultiplied: '2000', rowsAmount: '2000', rowsApart: '40' })]),
        [itemsOf('NOT_COMPARED_WITH_PURCHASE')]: resultsPage([resultRow({ outcome: 'NOT_COMPARED_WITH_PURCHASE', about: null, left: null, canDecide: false, purchaseWhyNot: 'NOT_IN_PURCHASES' })]),
    };
});
afterEach(() => {
    cleanup();
    mockPaint = null;
    jest.useRealTimers();
});

/** The page of one valuation, painted again when what it reads changes. */
function Page(props: { initialShow?: string; initialItem?: string }) {
    const [, paint] = React.useReducer((n: number) => n + 1, 0);
    React.useEffect(() => {
        mockPaint = paint;
    }, [paint]);
    return <ValuationClient tenantSlug="acme" runId="r-1" {...props} />;
}
const open = (over: Partial<RunView> = {}, props: { initialShow?: string; initialItem?: string } = {}) => {
    mockAnswers[RUN] = runView(over);
    return render(<Page {...props} />);
};
const figures = (over: Partial<ValuationFigures>): ValuationFigures => ({ ...runView().figures, ...over });
const summary = (over: Partial<RunSummary> = {}): RunSummary => ({ ...runView(), ...over });
const by = { id: 'u-2', name: 'Boris' };
const AT = '2026-01-13T09:00:00.000Z';

it('has no long dash, and nothing about writing down, in either language', () => {
    const all = JSON.stringify([en.auditInventoryValuation, bg.auditInventoryValuation]);
    expect(all).not.toMatch(/[–—]/);
    expect(all).not.toMatch(/write-?down needed|has to be written down|нужна е обезценка|трябва да се обезцени/i);
    const shape = (of: object): unknown => Object.fromEntries(Object.entries(of).map(([key, value]) => [key, typeof value === 'object' ? shape(value as object) : [...String(value).matchAll(/\{(\w+)[,}]/g)].map(([, name]) => name).sort()]));
    expect(shape(bg.auditInventoryValuation)).toEqual(shape(en.auditInventoryValuation));
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    describe('the list', () => {
        const show = () => render(<ValuationsClient tenantSlug="acme" initialAuditId="a-1" />);

        it('has words for every state it can be in, and one primary button', () => {
            const over = { closed: true, can: { make: false } };
            const states = [
                runsView(),
                runsView({ can: { make: false } }),
                runsView({ ...over, audit: { id: 'a-1', title: 'FY2025', status: 'CANCELLED' } }),
                runsView({ ...over, audit: { id: 'a-1', title: 'FY2025', status: 'COMPLETED' }, runs: [summary()] }),
                runsView({ runs: [summary()] }),
            ];
            for (const state of states) {
                mockAnswers[RUNS] = state;
                show();
                noKeys();
                expect(primaries().length).toBeLessThanOrEqual(1);
                expect(textOf(byId('valuations-materials'))).toBe(words().materials);
                cleanup();
            }
            mockAnswers['/audits'] = { rows: [], truncated: false };
            render(<ValuationsClient tenantSlug="acme" />);
            noKeys();
        });

        it('says of each what it found, and tells nothing tested from nothing found', () => {
            const { selling } = runView().figures;
            const given = (outOfDate: boolean, reviewed: boolean) => ({ at: AT, by, outOfDate, reviewed: reviewed ? { at: AT, by } : null });
            mockAnswers[RUNS] = runsView({
                runs: [
                    summary({ id: 'r-6', number: 6, setAside: { at: AT, by, code: 'WRONG_DATA', note: null } }),
                    summary({ id: 'r-5', number: 5, conclusion: given(false, true) }),
                    summary({ id: 'r-4', number: 4, figures: figures({ selling: null }), conclusion: given(false, false) }),
                    summary({ id: 'r-3', number: 3, figures: figures({ selling: { ...selling!, tested: { items: 0, value: '0', aboveZero: '0' }, above: NOTHING } }), conclusion: given(true, true) }),
                    summary({ id: 'r-2', number: 2, figures: figures({ selling: { ...selling!, above: NOTHING } }), parameters: { ...runView().parameters, groups: ['Kitchen'] } }),
                ],
            });
            show();
            noKeys();
            const table = textOf(byId('valuations-table'));
            for (const text of [either('961.00 EUR', '961,00 EUR'), words().list.notCompared, words().list.nothingTested, words().list.nothing, words().list.someGroups, words().list.setAside]) expect(table).toContain(text);
            for (const key of ['none', 'outOfDate', 'notReviewed', 'reviewed'] as const) expect(table).toContain(countWords().conclusion.state[key]);
            // The one set aside is not counted.
            expect(textOf(byId('valuations-to-conclude'))).toBe(
                either(
                    '1 valuation has no conclusion. 1 conclusion about a valuation was given before the last change. 1 conclusion about a valuation is not reviewed.',
                    '1 оценка е без заключение. 1 заключение за оценка е дадено преди последната промяна. 1 заключение за оценка не е прегледано.',
                ),
            );
        });
    });

    describe('the form', () => {
        const show = () => render(<NewValuationClient tenantSlug="acme" initialAuditId="a-1" />);
        const fill = () => {
            type('valuation-selling-vat', '20');
            type('valuation-discount', '7,5');
            type('valuation-selling-cost', '5');
            type('valuation-completion-cost', '0');
            press('valuation-compare-cost-NO');
        };
        const errorOf = (id: string) => textOf(byId(`${id}-error`));

        it('proposes days, a smallest share and a smallest difference as proposals, and nothing about costs, discounts or VAT', () => {
            show();
            noKeys();
            expect(primaries()).toEqual(['valuation-make']);
            expect(said()).toContain(words().materials);
            for (const id of ['valuation-selling-vat', 'valuation-discount', 'valuation-selling-cost', 'valuation-completion-cost']) expect((byId(id) as HTMLInputElement).value).toBe('');
            expect(byId('valuation-includes-vat')!.querySelector('[data-state="checked"]')).toBeNull();
            expect(textOf(byId('valuation-smallest-amount-description'))).toContain(either('Proposed', 'Предложено'));
            expect(textOf(byId('valuation-later-days-description'))).toContain(either('Proposed', 'Предложено'));
            // The header is shown whatever it says.
            expect(said()).toContain('Price with VAT');
            press('valuation-from-SALES');
            noKeys();
            expect(byId('valuation-days-before')).toBeNull();
            expect(byId('valuation-selling-vat')).toBeNull();
            expect(textOf(byId('valuation-smallest-share-description'))).toContain(either('Proposed', 'Предложено'));
            expect(textOf(byId('valuation-first-day-description'))).toContain(either('Proposed', 'Предложено'));
        });

        it('says when a price list is from after the day of the stock list, and when sales are from before it', () => {
            const view = runsView();
            const [prices, sales] = [view.choices.priceLists[0]!, view.choices.sales[0]!];
            mockAnswers[RUNS] = { ...view, choices: { ...view.choices, priceLists: [{ ...prices, periodEnd: '2026-02-15' }], sales: [{ ...sales, periodEnd: '2025-12-20' }] } };
            show();
            expect(textOf(byId('valuation-price-list-later'))).toMatch(/2026/);
            press('valuation-from-SALES');
            expect(textOf(byId('valuation-days-before'))).toBe(words().form.daysBefore);
            noKeys();
        });

        it('warns when the cost column says otherwise than what was answered, in both directions', () => {
            show();
            expect(byId('valuation-cost-header-warning')).toBeNull();
            press('valuation-includes-vat-NO');
            expect(textOf(byId('valuation-cost-header-warning'))).toBe(words().warning.COST_HEADER_SAYS_VAT);
            press('valuation-includes-vat-YES');
            expect(byId('valuation-cost-header-warning')).toBeNull();
            expect((byId('valuation-purchase-vat') as HTMLInputElement).value).toBe('');
            cleanup();
            const view = runsView();
            mockAnswers[RUNS] = { ...view, choices: { ...view.choices, purchases: [{ ...view.choices.purchases[0]!, costHeader: 'Without VAT', headerSaysVat: 'EXCLUDED' }] } };
            show();
            press('valuation-includes-vat-YES');
            expect(textOf(byId('valuation-cost-header-warning'))).toBe(words().form.headerSaysWithout);
        });

        it('says beside each answer what is missing, and sends nothing', () => {
            show();
            press('valuation-make');
            expect(sent).toHaveLength(0);
            noKeys();
            for (const id of ['valuation-selling-vat', 'valuation-discount', 'valuation-selling-cost', 'valuation-completion-cost', 'valuation-includes-vat']) expect(errorOf(id)).not.toBe('');
            expect(document.activeElement).toBe(byId('valuation-selling-vat'));
            type('valuation-selling-cost', '60');
            type('valuation-completion-cost', '40');
            press('valuation-make');
            expect(errorOf('valuation-selling-cost')).toBe(words().form.need.costs);
            // Nothing to compare with at all is no valuation, unless the list has its own arithmetic.
            press('valuation-from-NONE');
            press('valuation-compare-cost-NO');
            expect(textOf(byId('valuation-own'))).toBe(words().form.ownOnly);
        });

        it('sends what was chosen, a comma read as a point, and opens what was made', async () => {
            show();
            fill();
            press('valuation-make');
            await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/audits/inventory/valuation/r-1'));
            expect(sent[0]).toMatchObject({ method: 'POST', url: '/api/t/acme/audits/inventory/runs' });
            expect(sent[0]!.body).toEqual({
                auditId: 'a-1', procedure: 'VALUATION', datasetId: 'd-1', groups: null,
                selling: { from: 'PRICE_LIST', datasetId: 'd-2', sellingCost: '5', completionCost: '0', vatRate: '20', discount: '7.5', later: { days: expect.any(Number), used: true } },
                purchases: null, smallest: { amount: expect.any(String), percent: expect.any(String) }, commandKey: expect.any(String),
            });
        });

        it('puts a refusal beside the file it is about, and loses nothing that was typed', async () => {
            const cases = [
                [refuse('CURRENCIES_DIFFER', { list: 'EUR', beside: 'USD', side: 'SELLING' }), 'valuation-selling-data', 'USD'],
                [refuse('NO_ITEM_IN_COMMON', { sides: ['SELLING'] }), 'valuation-selling-data', '00123'],
                [refuse('DATASET_LINES_REMOVED', { side: 'LIST' }), 'valuation-list', words().refused.DATASET_LINES_REMOVED],
            ] as const;
            show();
            fill();
            for (const [answer, id, text] of cases) {
                reply = () => answer;
                press('valuation-make');
                await waitFor(() => expect(errorOf(id)).toContain(text));
                expect((byId('valuation-discount') as HTMLInputElement).value).toBe('7,5');
                noKeys();
                expect(said()).not.toContain('an English sentence');
            }
            // About no answer of the form: said on its own.
            reply = () => refuse('RUNS_MAX', { of: 'LIVE', max: 20 });
            press('valuation-make');
            await waitFor(() => expect(textOf(byId('valuation-new-said'))).toContain('20'));
            expect(mockPush).not.toHaveBeenCalled();
        });

        it('waits for an import or another calculation, asks again with the same key and can be stopped', async () => {
            jest.useFakeTimers();
            show();
            fill();
            reply = () => refuse('CALCULATION_WAITS', { waitsFor: 'CLIENT_DATA' });
            press('valuation-make');
            await act(() => jest.advanceTimersByTimeAsync(10));
            expect(textOf(byId('valuation-new-status'))).toBe(words().waiting.CLIENT_DATA);
            await act(() => jest.advanceTimersByTimeAsync(5_100));
            expect(sent).toHaveLength(2);
            expect(sent[1]!.body).toEqual(sent[0]!.body);
            press('valuation-stop-waiting');
            await act(() => jest.advanceTimersByTimeAsync(10_000));
            expect(sent).toHaveLength(2);
            expect(textOf(byId('valuation-new-said'))).toBe(words().waiting.stopped);
            expect((byId('valuation-discount') as HTMLInputElement).value).toBe('7,5');
            // The same answers find the same run, and another one is another run.
            reply = () => ({ status: 201, json: runView() });
            type('valuation-discount', '8');
            press('valuation-make');
            await act(() => jest.advanceTimersByTimeAsync(10));
            expect(sent[2]!.body.commandKey).not.toBe(sent[0]!.body.commandKey);
        });

        it('gives up after four minutes, and says when quiet hours end', async () => {
            jest.useFakeTimers();
            show();
            fill();
            reply = () => refuse('CALCULATION_WAITS', { waitsFor: 'ANOTHER_CALCULATION' });
            press('valuation-make');
            for (let i = 0; i < 50; i++) await act(() => jest.advanceTimersByTimeAsync(5_000));
            expect(textOf(byId('valuation-new-said'))).toBe(words().waiting.gaveUp);
            const asked = sent.length;
            reply = () => refuse('CALCULATION_WAITS', { waitsFor: 'QUIET_HOURS', after: '2026-01-13T04:30:00.000Z' });
            press('valuation-make');
            await act(() => jest.advanceTimersByTimeAsync(10_000));
            expect(sent).toHaveLength(asked + 1);
            expect(textOf(byId('valuation-new-said'))).toMatch(/\d{1,2}:\d{2}/);
            noKeys();
        });

        it('has words where a file is missing, cannot be used, or nothing can be made', () => {
            const view = runsView();
            const none = { stockLists: [], priceLists: [], sales: [], purchases: [] };
            const states = [
                runsView({ choices: none }),
                runsView({ choices: { ...none, stockLists: view.choices.stockLists.map((one) => ({ ...one, ownArithmetic: false })) } }),
                runsView({ choices: { ...view.choices, stockLists: view.choices.stockLists.map((one) => ({ ...one, why: 'STOCK_VALUE_MISSING' as const })), priceLists: view.choices.priceLists.map((one) => ({ ...one, why: 'DATASET_LINES_REMOVED' as const })), sales: [] } }),
                runsView({ can: { make: false } }),
                runsView({ closed: true, can: { make: false } }),
            ];
            for (const state of states) {
                mockAnswers[RUNS] = state;
                show();
                noKeys();
                if (state.can.make) {
                    press('valuation-make');
                    noKeys();
                    expect(sent).toHaveLength(0);
                } else expect(primaries()).toEqual([]);
                cleanup();
            }
        });
    });

    describe('one valuation', () => {
        const inTable = () => within(byId('valuation-table')!);
        const openItem = (name: string) => fireEvent.click(inTable().getAllByRole('button', { name })[0]!);

        it('sets what was tested beside what was really sold, and says what was not tested and why', () => {
            open();
            noKeys();
            expect(textOf(byId('valuation-tested'))).toContain(either('75,000.00 EUR of 100,000.00 EUR', '75 000,00 EUR от 100 000,00 EUR'));
            expect(textOf(byId('valuation-sold'))).toContain(words().result.soldUnknown);
            expect(textOf(byId('valuation-above'))).toContain(either('961.00 EUR', '961,00 EUR'));
            expect(textOf(byId('valuation-above'))).toContain(words().result.above);
            expect(textOf(byId('valuation-not-tested'))).toContain(words().why.NOT_IN_PRICES);
            expect(textOf(byId('valuation-not-tested'))).toContain(either('20,000.00 EUR', '20 000,00 EUR'));
            expect(textOf(byId('valuation-small'))).toContain(either('12.50 EUR', '12,50 EUR'));
            expect(textOf(byId('valuation-signs'))).toContain(words().sign.LOWER_PRICE_LATER);
            expect(textOf(byId('valuation-materials'))).toBe(words().materials);
            expect(primaries()).toEqual(['valuation-conclude']);
            cleanup();
            const { selling } = runView().figures;
            open({ parameters: { ...runView().parameters, selling: { from: 'SALES', datasetId: 'd-4', sellingCost: '5', completionCost: '2', vatRate: null, firstDay: '2025-12-01', lastDay: '2026-02-28', smallestShare: '10' } }, figures: figures({ selling: { ...selling!, soldValue: '20000' } }) });
            noKeys();
            expect(textOf(byId('valuation-sold'))).toContain(either('20,000.00 EUR', '20 000,00 EUR'));
            expect(textOf(byId('valuation-sold'))).toContain('20%');
        });

        it('never reads nothing tested as no problem', () => {
            const { selling } = runView().figures;
            open({ figures: figures({ selling: { ...selling!, tested: { items: 0, value: '0', aboveZero: '0' }, above: NOTHING, small: NOTHING }, purchases: null, arithmetic: null }) });
            expect(textOf(byId('valuation-above'))).toContain(words().result.nothingTested);
            expect(textOf(byId('valuation-above'))).not.toContain(words().result.none);
            mockAnswers[itemsOf('ABOVE_SELLING_PRICE')] = resultsPage([]);
            cleanup();
            open({ figures: figures({ selling: { ...selling!, tested: { items: 0, value: '0', aboveZero: '0' }, above: NOTHING }, purchases: null, arithmetic: null }) }, { initialShow: 'ABOVE_SELLING_PRICE' });
            expect(textOf(byId('valuation-none-to-show'))).toBe(words().said.NOTHING_TESTED.ABOVE_SELLING_PRICE);
        });

        it('says "none" of a comparison only with how much was compared, and another sentence where nothing was', () => {
            const { selling, purchases } = runView().figures;
            open({ figures: figures({ selling: { ...selling!, above: NOTHING }, purchases: { ...purchases!, above: NOTHING } }) });
            expect(textOf(byId('valuation-above'))).toContain(either('30 items were tested, and none of them', 'Нито един от 30 проверени артикула'));
            expect(textOf(byId('valuation-conclusion-open'))).not.toContain(words().said.NOT_COMPARED.ABOVE_SELLING_PRICE);
            cleanup();
            open({ figures: figures({ selling: null, purchases: null }) });
            expect(textOf(byId('valuation-conclusion-open'))).toContain(words().said.NOT_COMPARED.ABOVE_SELLING_PRICE);
            expect(textOf(byId('valuation-conclusion-open'))).toContain(words().said.NOT_COMPARED.ABOVE_LAST_PURCHASE);
        });

        it('says what is in no percentage, what counts as rounding, and never two notes as one item', () => {
            open();
            expect(textOf(byId('valuation-below-zero'))).toContain(either('-1,000.00 EUR', '-1000,00 EUR'));
            expect(textOf(byId('valuation-unknown'))).toContain(either('1 item', '1 артикул'));
            expect(textOf(byId('valuation-not-tested'))).toContain(either('at least 5,000.00 EUR', 'поне 5000,00 EUR'));
            expect(textOf(byId('valuation-rounding'))).toContain(either('0.005', '0,005'));
            // The same two items lack a unit in both comparisons.
            for (const side of ['selling', 'purchases']) expect(textOf(byId(`valuation-signs-${side}`))).toContain(either(`${words().sign.UNIT_NOT_IN_LIST}: 2 items`, `${words().sign.UNIT_NOT_IN_LIST}: 2 артикула`));
            expect(textOf(byId('valuation-even-out'))).toContain(either('40.00 EUR', '40,00 EUR'));
            press('valuation-show-marked');
            expect(textOf(byId('valuation-table'))).toContain(words().sign.ROWS_EVEN_OUT);
            openItem('Copper kettle');
            expect(textOf(byId('valuation-item-apart'))).toContain(either('40.00 EUR', '40,00 EUR'));
            noKeys();
        });

        it('says that sales up to the day of the list sold nothing of it, and what an import said of a file', () => {
            const { selling } = runView().figures;
            const days = (firstDay: string, lastDay: string): RunView['parameters'] => ({ ...runView().parameters, selling: { from: 'SALES', datasetId: 'd-4', sellingCost: '5', completionCost: '2', vatRate: null, firstDay, lastDay, smallestShare: '10' } });
            const sold = figures({ selling: { ...selling!, soldValue: '20000' } });
            const list = { ...runView().list, warnings: ['LEV_AFTER_CHANGEOVER', 'ZERO_COLUMN:amount'] };
            open({ parameters: days('2025-10-01', '2025-12-31'), figures: sold, list });
            expect(textOf(byId('valuation-sold'))).toContain(words().result.soldBefore);
            const notes = textOf(byId('valuation-file-notes'));
            expect(notes).toContain((mockLocale === 'en' ? en : bg).auditDatasets.warning.LEV_AFTER_CHANGEOVER);
            expect(notes).toContain((mockLocale === 'en' ? en : bg).auditDatasets.field.amount);
            noKeys();
            cleanup();
            open({ parameters: days('2025-12-31', '2026-02-28'), figures: sold });
            expect(textOf(byId('valuation-sold'))).toContain(words().result.sold);
            expect(textOf(byId('valuation-sold'))).toContain(words().result.soldSomeBefore);
        });

        it('shows each row of the list’s arithmetic with its numbers, and says when the rows are gone', () => {
            open({}, { initialShow: 'DOES_NOT_MULTIPLY' });
            openItem('Copper kettle');
            expect(textOf(byId('valuation-item-own'))).toContain(either('100 pcs × 20.30 = 2,030.00 EUR', '100 pcs × 20,30 = 2030,00 EUR'));
            expect(byId('valuation-item-rows-removed')).toBeNull();
            cleanup();
            open({ list: { ...runView().list, rowsRemoved: true } }, { initialShow: 'DOES_NOT_MULTIPLY' });
            openItem('Copper kettle');
            expect(textOf(byId('valuation-item-rows-removed'))).toBe(words().item.rowsRemoved);
            expect([...byId('valuation-item')!.querySelectorAll('a')].map(({ textContent }) => textContent)).not.toContain(words().item.toRow);
        });

        it('says what a price was corrected by, what was cancelled, and when there was only a later price', () => {
            const parameters: RunView['parameters'] = { ...runView().parameters, selling: { from: 'SALES', datasetId: 'd-4', sellingCost: '5', completionCost: '0', vatRate: null, firstDay: '2026-01-01', lastDay: '2026-02-28', smallestShare: '1' } };
            mockAnswers[itemsOf('ABOVE_SELLING_PRICE')] = resultsPage([resultRow({ quantitySold: '40', priceLow: '15', priceHigh: '22', priceOn: null, quantityReturned: '2', quantityCancelled: '5', priceCorrections: '-60' })]);
            open({ parameters, sources: [{ ...runView().sources[0]!, role: 'SALES' }, runView().sources[1]!] });
            openItem('Copper kettle');
            expect(textOf(byId('valuation-item-corrections'))).toContain(either('-60.00 EUR', '-60,00 EUR'));
            expect(textOf(byId('valuation-item-selling'))).toContain(either('left out: 5 pcs', 'не са включени: 5 pcs'));
            cleanup();
            mockAnswers[itemsOf('ABOVE_SELLING_PRICE')] = resultsPage([resultRow({ netPrice: null, priceOn: null, priceInFile: null, laterPrice: '16.2', laterPriceInFile: '21.6', laterPriceOn: '2026-02-01', signs: ['ONLY_LATER_PRICE'] })]);
            open();
            openItem('Copper kettle');
            expect(textOf(byId('valuation-item-later'))).toContain(either('there is no price', 'няма цена'));
            expect(byId('valuation-steps-selling')).not.toBeNull();
            noKeys();
        });

        it('says what was recorded after a conclusion, and opens what is not decided', () => {
            const given = { ordinal: 1, text: 'Fairly stated', by, at: AT, review: null, figures: figuresThen() };
            mockAnswers[itemsOf('ABOVE_SELLING_PRICE', undefined, 'no')] = resultsPage([resultRow({ name: 'Undecided tray' })]);
            open({
                conclusions: [given], conclusionOutOfDate: true, lastSignOff: 1,
                changedSince: { decisions: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 1, code: 'K-100', name: 'Copper kettle', decision: 'OTHER_COSTS', by, at: AT }], more: true, damaged: ['K-200'] },
            });
            const since = textOf(byId('valuation-conclusion-since'));
            for (const text of ['Copper kettle, K-100', words().decision.OTHER_COSTS, 'Boris', 'K-200', words().conclusion.changed.more]) expect(since).toContain(text);
            fireEvent.click(within(byId('valuation-conclusion-open')!).getAllByRole('button', { name: words().conclusion.open.show })[0]!);
            expect(textOf(byId('valuation-table'))).toContain('Undecided tray');
            noKeys();
        });

        it('has words for every state, warning, sign and reason', () => {
            const states: Partial<RunView>[] = [
                { figures: figures({ selling: null }), parameters: { ...runView().parameters, selling: null }, warnings: [...VALUATION_WARNINGS], formulasChanged: true },
                { closed: true, audit: { id: 'a-1', title: 'FY2025', status: 'CANCELLED' }, can: { record: false, review: false, export: true } },
                { setAside: { at: AT, by, code: 'OTHER_REASON', note: 'Made twice' }, list: { ...runView().list, deleted: true }, can: { record: false, review: false, export: true } },
                { damaged: [{ code: 'K-100', name: 'Copper kettle', group: null, unit: 'pcs', count: { id: 'c-1', number: 1, label: 'Year end', countedOn: '2025-12-30' }, damaged: '3', counted: '99', listed: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 1 }] }] },
            ];
            for (const state of states) {
                open(state);
                press('valuation-how-open');
                noKeys();
                expect(primaries().length).toBeLessThanOrEqual(1);
                cleanup();
            }
            const { outcome, why, sign, decision, warning } = words();
            for (const code of VALUATION_OUTCOMES) expect(outcome[code]).toBeTruthy();
            for (const code of [...SELLING_WHY_NOT, ...PURCHASE_WHY_NOT]) expect(why[code]).toBeTruthy();
            for (const code of VALUATION_SIGNS) expect(sign[code]).toBeTruthy();
            for (const code of VALUATION_DECISION_CODES) expect(decision[code]).toBeTruthy();
            for (const code of VALUATION_WARNINGS) expect(warning[code]).toBeTruthy();
            for (const code of RUN_SET_ASIDE_CODES) expect(words().aside.code[code]).toBeTruthy();
        });

        it('shows the items of what is asked for, and says when not all are listed', async () => {
            mockAnswers[itemsOf('ABOVE_SELLING_PRICE')] = resultsPage(undefined, { nextAfter: '50', listed: 60 });
            const { selling } = runView().figures;
            open({ figures: figures({ selling: { ...selling!, above: { items: 1_200, amount: '961' } }, listed: { ...runView().figures.listed, ABOVE_SELLING_PRICE: 60 } }) });
            expect(textOf(byId('valuation-rows-cut'))).toContain(either('60 of 1,200', '60 от 1200'));
            reply = () => ({ status: 200, json: resultsPage([resultRow({ rank: 51, code: 'K-900', name: 'Late tray' })], { listed: 60 }) });
            press('valuation-more');
            await waitFor(() => expect(textOf(byId('valuation-table'))).toContain('Late tray'));
            expect(sent[0]!.url).toBe(`/api/t/acme${itemsOf('ABOVE_SELLING_PRICE', '50')}`);
            expect(byId('valuation-more')).toBeNull();
            for (const outcome of VALUATION_OUTCOMES.slice(1)) {
                cleanup();
                open({}, { initialShow: outcome });
                noKeys();
                expect(textOf(byId('valuation-table'))).toContain('Copper kettle');
            }
        });

        it('opens an item with how its figure was worked out, one step at a time', () => {
            open();
            openItem('Copper kettle');
            noKeys();
            const steps = [...byId('valuation-steps-selling')!.querySelectorAll('li')].map(textOf);
            const has = [
                ['21.60 EUR', '21,60 EUR'],
                ['21.60 ÷ 1.2 = 18.00 EUR', '21,60 ÷ 1,2 = 18,00 EUR'],
                ['18.00 × 0.9 = 16.20 EUR', '18,00 × 0,9 = 16,20 EUR'],
                ['16.20 × 0.95 = 15.39 EUR', '16,20 × 0,95 = 15,39 EUR'],
                ['15.39 × 100 = 1,539.00 EUR', '15,39 × 100 = 1539,00 EUR'],
                ['2,000.00 − 1,539.00 = 461.00 EUR', '2000,00 − 1539,00 = 461,00 EUR'],
            ];
            expect(steps).toHaveLength(has.length);
            has.forEach(([en_, bg_], i) => expect(steps[i]).toContain(either(en_!, bg_!)));
            expect(textOf(byId('valuation-steps-purchase'))).toContain(either('900.00 ÷ 50 pcs = 18.00 EUR', '900,00 ÷ 50 pcs = 18,00 EUR'));
            expect(window.location.search).toContain('item=1');
        });

        it('opens an item from a link that the list has not read yet', () => {
            mockAnswers[itemsOf('ABOVE_SELLING_PRICE', '69')] = resultsPage([resultRow({ rank: 70, code: 'K-700', name: 'Far tray' })]);
            open({}, { initialShow: 'ABOVE_SELLING_PRICE', initialItem: '70' });
            expect(textOf(byId('valuation-item'))).toContain(either('461.00 EUR', '461,00 EUR'));
            cleanup();
            mockAnswers[itemsOf('ABOVE_SELLING_PRICE', '98')] = resultsPage([]);
            open({}, { initialShow: 'ABOVE_SELLING_PRICE', initialItem: '99' });
            expect(textOf(byId('valuation-item-gone'))).toBe(words().item.gone);
        });

        it('takes a decision with how it is known, and says each lack at its field', async () => {
            open();
            openItem('Copper kettle');
            press('valuation-decision-save');
            expect(sent).toHaveLength(0);
            expect(textOf(byId('valuation-decision-code-error'))).toBe(countWords().results.chooseOne);
            press('valuation-decision-PRICE_NOT_TYPICAL');
            fireEvent.click(screen.getByRole('radio', { name: countWords().results.explainsPart }));
            press('valuation-decision-save');
            expect(textOf(byId('valuation-decision-explained-error'))).toBe(words().refused.EXPLAINED_NEEDED);
            type('valuation-decision-explained', '9999');
            type('valuation-decision-note', 'Contract 7 has another price');
            reply = () => refuse('EXPLAINED_TOO_MUCH', {}, 400);
            press('valuation-decision-save');
            await waitFor(() => expect(textOf(byId('valuation-decision-explained-error'))).toBe(words().refused.EXPLAINED_TOO_MUCH));
            expect((byId('valuation-decision-note') as HTMLTextAreaElement).value).toBe('Contract 7 has another price');
            type('valuation-decision-explained', '400');
            const decided = resultRow({ decisions: [runDecision({ code: 'PRICE_NOT_TYPICAL', explained: '400', note: 'Contract 7 has another price' })], left: '61' });
            reply = () => ({ status: 200, json: { row: decided, run: runView({ standsOn: 'stand-2' }) } });
            press('valuation-decision-save');
            await waitFor(() => expect(textOf(byId('valuation-item-decision'))).toContain(either('61.00 EUR', '61,00 EUR')));
            expect(sent.at(-1)!.body).toEqual({ outcome: 'ABOVE_SELLING_PRICE', rank: 1, after: 0, code: 'PRICE_NOT_TYPICAL', explained: '400', note: 'Contract 7 has another price', commandKey: expect.any(String) });
            expect(byId('valuation-decision-form')).toBeNull();
            noKeys();
        });

        it('shows a colleague’s decision before one’s own is saved, and keeps what was typed', async () => {
            open();
            openItem('Copper kettle');
            press('valuation-decision-ERROR');
            type('valuation-decision-note', 'Mine');
            const theirs: ResultRow = resultRow({ decisions: [runDecision({ code: 'OTHER', explained: '461', note: 'Theirs', by })], left: '0' });
            mockNow[itemsOf('ABOVE_SELLING_PRICE')] = resultsPage([theirs]);
            reply = () => refuse('DECISION_CHANGED');
            press('valuation-decision-save');
            await waitFor(() => expect(textOf(byId('valuation-decision-changed'))).toContain('Boris'));
            expect(textOf(byId('valuation-decision-changed'))).toContain('Theirs');
            expect((byId('valuation-decision-note') as HTMLTextAreaElement).value).toBe('Mine');
            expect((byId('valuation-decision-save') as HTMLButtonElement).disabled).toBe(true);
            press('valuation-decision-read');
            reply = () => ({ status: 200, json: { row: theirs, run: runView() } });
            press('valuation-decision-save');
            await waitFor(() => expect(sent).toHaveLength(2));
            expect(sent[1]!.body.after).toBe(1);
        });

        it('asks before it throws a typed decision away', () => {
            open();
            openItem('Copper kettle');
            type('valuation-decision-note', 'Half a thought');
            fireEvent.click(screen.getByRole('button', { name: (mockLocale === 'en' ? en : bg).common.close }));
            expect(textOf(screen.getAllByRole('dialog').at(-1)!)).toContain(countWords().results.leaveTitle);
            expect(byId('valuation-decision-note')).not.toBeNull();
        });

        it('takes a conclusion on what was read, and says when somebody concluded meanwhile', async () => {
            open();
            press('valuation-conclude');
            expect(sent).toHaveLength(0);
            expect(textOf(byId('valuation-conclusion-text-error'))).toBe(words().refused.CONCLUSION_NEEDED);
            type('valuation-conclusion-text', 'Fairly stated');
            const theirs = { ordinal: 1, text: 'I think not', by, at: AT, review: null, figures: figuresThen({ damaged: [['K-100', 'c-1', '3', '99']] }) };
            mockNow[RUN] = runView({ conclusions: [theirs], lastSignOff: 1, conclusion: { at: AT, by, outOfDate: false, reviewed: null } });
            reply = () => refuse('CONCLUSION_CHANGED');
            press('valuation-conclude');
            await waitFor(() => expect(textOf(byId('valuation-conclusion-changed'))).toContain('Boris'));
            expect((byId('valuation-conclusion-text') as HTMLTextAreaElement).value).toBe('Fairly stated');
            expect(textOf(byId('valuation-conclusion-last'))).toContain('I think not');
            reply = () => ({ status: 200, json: runView({ conclusions: [{ ...theirs, ordinal: 2, text: 'Fairly stated' }, theirs], lastSignOff: 2 }) });
            press('valuation-conclude');
            await waitFor(() => expect(textOf(byId('valuation-conclusion-last'))).toContain('Fairly stated'));
            expect(sent.at(-1)!.body).toMatchObject({ conclusion: 'Fairly stated', standsOn: 'stand-1', after: 1 });
            expect(byId('valuation-conclusions-earlier')).not.toBeNull();
            noKeys();
        });

        it('lets another person review, saying what is open first', async () => {
            const given = { ordinal: 3, text: 'Fairly stated', by, at: AT, review: null, figures: figuresThen() };
            open({ conclusions: [given], lastSignOff: 3, can: { record: true, review: true, export: true } });
            expect(primaries()).toEqual(['valuation-review']);
            press('valuation-review');
            await waitFor(() => expect(textOf(byId('valuation-review-text'))).toContain('Boris'));
            expect(textOf(byId('valuation-review-text'))).toContain(countWords().conclusion.nowOpen);
            reply = () => ({ status: 200, json: runView({ conclusions: [{ ...given, review: { by, at: AT } }], lastSignOff: 4 }) });
            fireEvent.click(screen.getByRole('button', { name: countWords().conclusion.reviewConfirm }));
            await waitFor(() => expect(textOf(byId('valuation-conclusion-last'))).toContain(countWords().conclusion.reviewed));
            expect(sent[0]!.body).toEqual({ conclusion: 3, commandKey: expect.any(String) });
        });

        it('sets it aside with why, names the newer one, and saves the Excel file', async () => {
            mockAnswers[RUNS] = runsView({ runs: [summary({ id: 'r-9', number: 9 }), summary(), summary({ id: 'r-0', number: 1, setAside: { at: AT, by, code: 'WRONG_SETTINGS', note: 'No discount' } })], newestId: 'r-9' });
            open({ newer: { id: 'r-9', number: 9 } });
            expect(byId('valuation-newer')!.querySelector('a')!.getAttribute('href')).toBe('/t/acme/audits/inventory/valuation/r-9');
            expect(textOf(byId('valuation-others'))).toContain('No discount');
            reply = () => refuse('NOT_FIELDWORK', {}, 403);
            press('valuation-export');
            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining(words().refused.NOT_FIELDWORK)));
            reply = () => ({ status: 200, json: {} });
            press('valuation-export');
            await waitFor(() => expect(mockSaveBlob).toHaveBeenCalledWith(expect.anything(), 'valuation-2.xlsx'));
            press('valuation-set-aside');
            press('valuation-aside-save');
            expect(textOf(byId('valuation-aside-code-error'))).toBe(words().refused.CODE_NEEDED);
            press('valuation-aside-OTHER_REASON');
            press('valuation-aside-save');
            expect(textOf(byId('valuation-aside-note-error'))).toBe(words().refused.NOTE_NEEDED);
            type('valuation-aside-note', 'Made twice');
            reply = () => ({ status: 200, json: runView({ setAside: { at: AT, by, code: 'OTHER_REASON', note: 'Made twice' }, can: { record: false, review: false, export: true } }) });
            press('valuation-aside-save');
            await waitFor(() => expect(textOf(byId('valuation-aside'))).toContain('Made twice'));
            expect(sent.at(-1)).toMatchObject({ method: 'PATCH', body: { setAside: { code: 'OTHER_REASON', note: 'Made twice' } } });
            expect(byId('valuation-set-aside')).toBeNull();
            noKeys();
        });

        it('says that it could not be read', () => {
            delete mockAnswers[RUN];
            mockFailing = RUN;
            render(<Page />);
            noKeys();
            expect(byId('valuation-found')).toBeNull();
        });
    });

    it('is told on the register and on its item', () => {
        render(<ListValuation tenantSlug="acme" currency="EUR" valuation={{ id: 'r-1', number: 2, someGroups: true, tested: figuresThen().tested, found: { ABOVE_SELLING_PRICE: { items: 2, amount: '961' }, ABOVE_LAST_PURCHASE: NOTHING, DOES_NOT_MULTIPLY: NOTHING }, notTested: { items: 7, value: '25000', unknown: 1 }, conclusion: 'outOfDate' }} />);
        noKeys();
        expect(textOf(byId('inventory-valuation'))).toContain(either('961.00 EUR', '961,00 EUR'));
        expect(textOf(byId('inventory-valuation'))).toContain(either('25,000.00 EUR', '25 000,00 EUR'));
        // Of one item a part of the value is not known, and nothing was off against the purchases.
        expect(textOf(byId('inventory-valuation'))).toContain(either('Not tested: 7 items, at least 25,000.00 EUR.', 'Непроверено: 7 артикула, поне 25 000,00 EUR.'));
        expect(textOf(byId('inventory-valuation'))).toContain(either('18 items were compared, and none of them', 'Нито един от 18 сравнени артикула'));
        expect(textOf(byId('inventory-valuation'))).toContain(countWords().conclusion.state.outOfDate);
        cleanup();
        // Only the arithmetic was asked for: that is no word about prices.
        const none = { ABOVE_SELLING_PRICE: NOTHING, ABOVE_LAST_PURCHASE: NOTHING, DOES_NOT_MULTIPLY: NOTHING };
        render(<ListValuation tenantSlug="acme" currency="EUR" valuation={{ id: 'r-1', number: 2, someGroups: false, tested: { ...figuresThen().tested, selling: null, purchases: null }, found: none, notTested: { items: 0, value: '0', unknown: 0 }, conclusion: 'none' }} />);
        expect(textOf(byId('inventory-valuation'))).toContain(words().said.NOT_COMPARED.ABOVE_SELLING_PRICE);
        expect(textOf(byId('inventory-valuation'))).toContain(either('60 rows were tested, and no item', 'В 60 проверени реда'));
        cleanup();
        render(
            <ItemValuations
                tenantSlug="acme"
                valuations={[
                    { id: 'r-1', number: 2, setAside: false, currency: 'EUR', otherList: true, rows: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 4, about: '461', left: '61', whyNot: null, signs: [], decision: 'OTHER' }] },
                    { id: 'r-0', number: 1, setAside: true, currency: 'EUR', otherList: false, rows: [{ outcome: 'NOT_TESTED', rank: 9, about: null, left: null, whyNot: 'NOT_IN_PRICES', signs: [], decision: null }] },
                ]}
            />,
        );
        noKeys();
        const [first, second] = [...byId('inventory-item-valuations')!.querySelectorAll('li')];
        expect(first!.querySelector('a')!.getAttribute('href')).toBe('/t/acme/audits/inventory/valuation/r-1?show=ABOVE_SELLING_PRICE&item=4');
        expect(textOf(first!)).toContain(either('61.00 EUR', '61,00 EUR'));
        expect(textOf(second!)).toContain(words().why.NOT_IN_PRICES);
        expect(textOf(second!)).toContain(words().onItem.setAside);
    });
});
