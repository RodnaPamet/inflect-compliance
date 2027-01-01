/**
 * The inventory register's page (Infleqt Audit 7a), in both languages.
 *
 *   - no words are missing, in any state the page has;
 *   - the total stands beside the balance, and what is not agreed says so;
 *   - what the data is not enough for is named, with what to ask the client for;
 *   - a list whose rows were removed says how to have them again;
 *   - what was typed as a balance is shown as it was understood, and one request
 *     goes out with one key however often it is sent;
 *   - one button is the primary one.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
let answers: Record<string, unknown>;
let failures: Record<string, unknown>;
const asked: string[] = [];
const mutate = jest.fn();
const intervals: Record<string, number> = {};
/** As the real one does: while an answer is on its way the one before it stays, unless the caller says it may not. */
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null, options: { keepPreviousData?: boolean; refreshInterval?: (latest: unknown) => number } = {}) => {
        const before = jest.requireActual<typeof React>('react').useRef<unknown>(undefined);
        if (key) asked.push(key);
        const own = key ? answers[key] : undefined;
        if (own !== undefined) before.current = own;
        if (key && options.refreshInterval) intervals[key] = options.refreshInterval(own);
        return { data: own ?? (options.keepPreviousData === false ? undefined : before.current), isLoading: key !== null && !(key in answers) && !(key in failures), error: key ? failures[key] : undefined, mutate };
    },
}));

import { InventoryClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/InventoryClient';
import type { InventoryItemView, InventoryReadinessView, StockListView } from '@/app-layer/usecases/audit-inventory';
import type { LedgerBalanceView } from '@/app-layer/usecases/audit-inventory-ledger';
import { INVENTORY_ASKS } from '@/lib/audit-inventory/asks';
import { REGISTER_LOOKS } from '@/lib/audit-inventory/register';
import { INVENTORY_PROCEDURES, type NotEnough } from '@/lib/audit-datasets/column-uses';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const words = () => (mockLocale === 'en' ? en : bg).auditInventory;
const byId = (id: string) => document.getElementById(id);
const all = (text: string, id: string) => expect(byId(id)?.textContent?.replace(/[\u00a0\u202f]/g, ' ')).toContain(text);

const READY = INVENTORY_PROCEDURES.map((procedure) => ({ procedure, why: null, without: [] }));
const list = (over: Partial<StockListView> = {}): StockListView => ({
    id: 'd-1', label: 'Stock at year end', day: '2025-12-31', currency: 'EUR', total: '2500000', lines: 41_200, linesWithoutValue: 0, why: null, contentHash: 'h1', fileKey: 'f1', importedAt: '2026-01-10T09:00:00.000Z', rowsRemoved: null, requestReopened: null, readiness: READY as StockListView['readiness'], valuation: null, ...over,
});
const view = (over: Partial<InventoryReadinessView> = {}): InventoryReadinessView => ({
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, lists: [list()], withoutList: [], counts: { all: 0, withoutConclusion: 0, conclusionOutOfDate: 0, notReviewed: 0 }, valuations: { all: 0, withoutConclusion: 0, conclusionOutOfDate: 0, notReviewed: 0 }, can: { record: true, import: true, request: true }, ...over,
});
const lineFound = (over: Partial<InventoryItemView['counts'][number]['lines'][number]>): InventoryItemView['counts'][number]['lines'][number] => ({ place: 'Main', unit: 'pcs', bookQuantity: '7', state: 'COUNTED', counted: null, why: null, difference: null, differenceValue: null, error: null, decision: null, ...over });
const balance = (over: Partial<LedgerBalanceView> = {}): LedgerBalanceView => ({
    id: 'b-1', number: 1, day: '2025-12-31', currency: 'EUR', balance: '2512000', accounts: '302, 303', readFrom: 'TB 31.12', note: null, recordedAt: '2026-01-11T10:00:00.000Z', recordedBy: { id: 'u', name: 'Ana' },
    lists: [{ datasetId: 'd-1', label: 'Stock at year end', contentHash: 'h1', total: '2500000', linesWithoutValue: 0, deleted: false }], requestsReopened: [], listTotal: '2500000', difference: '-12000', ...over,
});
const ITEMS = [
    { code: 'K-1', name: 'Kettle', group: 'Kitchen', unit: 'pcs', severalUnits: false, lines: 1, quantity: { value: '7', whole: true }, value: { value: '21.5', whole: true }, unitCost: '3.071429', tested: null },
    { code: 'K-2', name: null, group: null, unit: null, severalUnits: true, lines: 3, quantity: { value: '9', whole: true }, value: { value: '4', whole: false }, unitCost: null, tested: null },
    { code: 'K-3', name: 'Pan', group: null, unit: null, severalUnits: false, lines: 1, quantity: { value: '2', whole: true }, value: { value: null, whole: false }, unitCost: null, tested: null },
];
const [READINESS, LEDGER, FACETS, FIRST] = ['/audits/inventory/readiness?auditId=a-1', '/audits/inventory/ledger?auditId=a-1', '/audits/inventory/facets?datasetId=d-1', '/audits/inventory/items?datasetId=d-1&order=code'];

const show = (props: Partial<React.ComponentProps<typeof InventoryClient>> = {}) => render(<InventoryClient tenantSlug="acme" initialOrder="code" {...props} />);

beforeEach(() => {
    jest.clearAllMocks();
    asked.length = 0;
    mockLocale = 'en';
    window.history.replaceState(null, '', '/t/acme/audits/inventory');
    failures = {};
    answers = {
        '/audits': { rows: [{ id: 'a-old', title: 'FY2024', status: 'COMPLETED' }, { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }], truncated: false },
        [READINESS]: view(),
        [LEDGER]: { balances: [] },
        [FACETS]: { items: 40_800, looks: { COST_MISSING: 12, ZERO_QUANTITY: 0, BELOW_ZERO: 3, SEVERAL_UNITS: 1 }, groups: [{ name: 'Kitchen', items: 40_000 }, { name: null, items: 800 }], cut: false },
        [FIRST]: { items: ITEMS, nextAfter: 'K-3', narrow: false, namesLeftOut: false, lookAlikes: false },
    };
});
afterEach(cleanup);

/** Nothing on the page is the name of a word that is not there. */
const noKeys = () => expect(document.body.textContent).not.toMatch(/auditInventory\.|\b(?:ledger|readiness|why|look|item|empty|removed|askAction)\.[A-Za-z]/);
/** The primary look is the brand's own fill. */
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('has words for each state, both ways round', () => {
        const lacking = INVENTORY_PROCEDURES.map((procedure, i) => ({ procedure, why: (['DATASET_LINES_REMOVED', 'NO_PRICE_TO_COMPARE', 'NO_MOVEMENT_DATES', 'DOCUMENT_NUMBER_MISSING'] as const)[i]!, without: [] }));
        const states: [string, Partial<InventoryReadinessView>][] = [
            ['no list', { lists: [], withoutList: INVENTORY_PROCEDURES.map((procedure) => ({ procedure, why: 'NO_STOCK_LIST', without: [] })) }],
            ['importing', { lists: [], withoutList: INVENTORY_PROCEDURES.map((procedure) => ({ procedure, why: 'DATASET_NOT_COMPLETE', without: [] })) }],
            ['adding up', { lists: [list({ why: 'DATASET_NOT_SUMMARISED' })] }],
            ['could not be added up', { lists: [list({ why: 'DATASET_SUMMARY_FAILED', readiness: INVENTORY_PROCEDURES.map((procedure) => ({ procedure, why: 'DATASET_SUMMARY_FAILED', without: [] })) })] }],
            ['completed', { audit: { id: 'a-1', title: 'FY2025', status: 'COMPLETED' }, closed: true, can: { record: false, import: false, request: false }, lists: [list({ readiness: lacking })] }],
            ['cancelled without a list', { audit: { id: 'a-1', title: 'FY2025', status: 'CANCELLED' }, closed: true, can: { record: false, import: false, request: false }, lists: [], withoutList: INVENTORY_PROCEDURES.map((procedure) => ({ procedure, why: 'NO_STOCK_LIST', without: [] })) }],
            ['enough in part', { lists: [list({ readiness: [{ procedure: 'VALUATION', why: null, without: ['NO_PRICE_TO_COMPARE'] }, { procedure: 'SLOW_MOVING', why: null, without: ['MOVEMENTS_UNDER_A_YEAR'] }] })] }],
            ['no costs', { lists: [list({ total: null, currency: null, readiness: [{ procedure: 'COUNT', why: null, without: ['STOCK_VALUE_MISSING', 'NO_PLACE_COLUMN'] }] })] }],
            ['lacking', { lists: [list({ readiness: lacking, linesWithoutValue: 4 })] }],
            ['rows removed', { lists: [list({ rowsRemoved: { at: '2027-01-01T00:00:00.000Z', file: null, againId: null } })] }],
        ];
        for (const [name, over] of states) {
            answers[READINESS] = view(over);
            show();
            fireEvent.click(byId('inventory-readiness-open')!);
            noKeys();
            expect([name, document.body.textContent!.includes(words().title)]).toEqual([name, true]);
            cleanup();
        }
    });

    it('shows the list beside the accounts, and the difference in words', () => {
        show();
        all(words().ledger.notAgreed, 'inventory-ledger');
        expect(byId('inventory-difference')).toBeNull();
        cleanup();

        answers[LEDGER] = { balances: [balance({ note: 'Goods on the way' }), balance({ id: 'b-0', number: 0, balance: '1', difference: '2499999' })] };
        show();
        const [money, off] = locale === 'en' ? ['2,512,000.00 EUR', '12,000.00 EUR'] : ['2 512 000,00 EUR', '12 000,00 EUR'];
        all(money, 'inventory-ledger');
        all(words().ledger.listLower.replace('{amount}', off), 'inventory-ledger');
        // Where it is from, the earlier record and the correction are folded away: the items come first.
        expect([byId('inventory-balance-from'), byId('inventory-record-balance')]).toEqual([null, null]);
        fireEvent.click(byId('inventory-balance-details')!);
        all('Goods on the way', 'inventory-balance-from');
        all('302, 303', 'inventory-balance-from');
        all('1', 'inventory-earlier-balances');
        expect(byId('inventory-record-balance')!.textContent).toBe(words().ledger.correct);
        noKeys();
    });

    it('says that the two agree to the cent, and not while rows have no value', () => {
        const shown = (over: Partial<LedgerBalanceView>, linesWithoutValue = 0) => {
            answers[LEDGER] = { balances: [balance({ ...over, lists: [{ datasetId: 'd-1', label: 'Stock at year end', contentHash: 'h1', total: over.listTotal!, linesWithoutValue, deleted: false }] })] };
            show();
            const difference = byId('inventory-difference')!;
            const found = [difference.closest('[data-testid="kpi-stat"]')!.textContent, difference.className.includes('content-success')] as const;
            noKeys();
            cleanup();
            return found;
        };
        expect(shown({ listTotal: '10', balance: '10', difference: '0' })).toEqual([expect.stringContaining(words().ledger.agrees), true]);
        const rounded = shown({ listTotal: '9.9999', balance: '10', difference: '-0.0001' });
        expect(rounded).toEqual([expect.stringContaining(words().ledger.agreesRounded), true]);
        expect(rounded[0]).toContain(locale === 'en' ? '0.0001' : '0,0001');
        const part = shown({ listTotal: '10', balance: '10', difference: '0' }, 3);
        expect(part).toEqual([expect.stringContaining('3'), false]);
        expect(part[0]).not.toContain(words().ledger.agrees);
    });

    it('shows the items, and says what is missing of one instead of a zero', () => {
        show();
        const table = byId('inventory-table')!;
        const text = table.textContent!.replace(/[\u00a0\u202f]/g, ' ');
        expect(text).toContain('Kettle');
        expect(text).toContain(locale === 'en' ? '21.50 EUR' : '21,50 EUR');
        expect(text).toContain(words().item.severalUnits);
        expect(text).toContain(words().item.valueNotWhole);
        expect(text).toContain(words().item.noValue);
        // The real library puts the thousands apart as the language does; the test's own does not.
        all(locale === 'en' ? '40800 items' : '40800 артикула', 'inventory-about-list');
        noKeys();
    });

    it('opens an item with its rows and what the other data says', () => {
        answers['/audits/inventory/item?datasetId=d-1&code=K-1'] = {
            item: { ...ITEMS[0], lastMovementOn: { day: '2025-04-01', whole: false }, severalNames: true, severalGroups: true },
            currency: 'EUR',
            rows: { columns: ['itemCode', 'quantity', 'warehouse'], lines: [{ lineNo: 1_204, values: ['K-1', '7', 'Main'] }], more: true, removed: false },
            elsewhere: [
                { datasetId: 'd-2', datasetKind: 'SALES_LINES', label: 'Sales', periodStart: '2025-01-01', periodEnd: '2025-12-31', currency: 'EUR', vatBasis: 'INCLUDED', linesRemoved: false, unit: null, unitVariants: 0, lastInOn: null, lastOutOn: '2025-11-02', latestUnitValue: '5', latestUnitValueOn: '2025-11-02' },
                { datasetId: 'd-3', datasetKind: 'PRICE_LIST', label: 'Prices', periodStart: null, periodEnd: '2025-12-31', currency: null, vatBasis: 'EXCLUDED', linesRemoved: false, unit: null, unitVariants: 0, lastInOn: null, lastOutOn: null, latestUnitValue: null, latestUnitValueOn: null },
            ],
            counts: [
                {
                    id: 'c-2', number: 2, label: 'Year end', currency: 'EUR', setAside: false,
                    lines: [
                        lineFound({ place: 'Main', counted: '5', difference: '-2', differenceValue: '-6.142858' }),
                        lineFound({ place: 'Yard', counted: '9', difference: '2', differenceValue: null }),
                        lineFound({ place: 'Shop', counted: '7', difference: '0', differenceValue: '0' }),
                        lineFound({ place: 'Port', counted: '6', why: 'COUNT_NEEDS_COMPARISON' }),
                        lineFound({ place: 'Van', state: 'NOT_COUNTED' }),
                    ],
                },
                { id: 'c-1', number: 1, label: 'First try', currency: null, setAside: true, lines: [lineFound({ place: '', bookQuantity: null, counted: '4', why: 'NO_LIST' })] },
            ],
            valuations: [],
        };
        show({ initialItem: 'K-1' });
        const sheet = byId('inventory-item')!;
        expect([...byId('inventory-item-counts')!.querySelectorAll('li')].map((li) => [li.textContent, li.querySelector('a')!.getAttribute('href')])).toEqual([
            [expect.stringMatching(/^2\. Year end/), '/t/acme/audits/inventory/counts/c-2?tab=results'],
            [expect.stringMatching(new RegExp(`^1\\. First try, ${words().item.countSetAside}`)), '/t/acme/audits/inventory/counts/c-1?tab=results'],
        ]);
        const [found, of, short, over, same, wait, cannot, noList] =
            locale === 'en'
                ? ['Counted 5 pcs', 'book quantity 7 pcs', 'shortage: 2 pcs, 6.14 EUR', 'surplus: 2 pcs', 'pcs; no difference', en.auditInventoryCount.results.notCompared.COUNT_NEEDS_COMPARISON, 'Could not be counted', en.auditInventoryCount.results.notCompared.NO_LIST]
                : ['Преброено 5 pcs', 'по счетоводни данни 7 pcs', 'липса: 2 pcs, 6,14 EUR', 'излишък: 2 pcs', 'pcs; няма разлика', bg.auditInventoryCount.results.notCompared.COUNT_NEEDS_COMPARISON, 'Не може да се преброи', bg.auditInventoryCount.results.notCompared.NO_LIST];
        for (const said of [found!, of!, short!, over!, same!, wait!, cannot!, noList!]) all(said, 'inventory-item-counts');
        expect(sheet.textContent).toContain('Main');
        expect(within(byId('inventory-item-elsewhere')!).getByRole('link', { name: 'Sales' }).getAttribute('href')).toBe('/t/acme/audits/datasets/d-2');
        all(words().item.lastSale, 'inventory-item-elsewhere');
        all(words().item.withVat, 'inventory-item-elsewhere');
        all(words().item.elsewhereNothing, 'inventory-item-elsewhere');
        // Nothing in it takes the focus, so it does itself, or the keyboard could not scroll it.
        expect(sheet.closest('[data-sheet-body]')!.getAttribute('tabindex')).toBe('0');
        // The average is called one, so it is not taken for the cost in the client's row.
        expect(sheet.textContent).toContain(words().item.unitCostHint);
        noKeys();
        cleanup();
        answers['/audits/inventory/item?datasetId=d-1&code=K-1'] = { item: { ...ITEMS[0], quantity: { value: '-4', whole: true }, unitCost: null, lastMovementOn: null, severalNames: false, severalGroups: false }, currency: 'EUR', rows: { columns: [], lines: [], more: false, removed: true }, elsewhere: [], counts: [], valuations: [] };
        show({ initialItem: 'K-1' });
        expect(byId('inventory-item-counts')).toBeNull();
        all(words().item.noUnitCost.QUANTITY_NOT_ABOVE_ZERO, 'inventory-item');
        noKeys();
    });

    it('says how many counts are not concluded, and which items were counted, once there is a count', () => {
        show();
        expect([byId('counts-to-conclude'), byId('inventory-table')!.textContent!.includes(words().testCount)]).toEqual([null, false]);
        cleanup();

        answers[READINESS] = view({ closed: true, counts: { all: 4, withoutConclusion: 2, conclusionOutOfDate: 1, notReviewed: 1 }, can: { record: false, import: false, request: false } });
        answers[FIRST] = { ...(answers[FIRST] as object), items: [...(['DIFFERENCE', 'TO_COUNT', 'NOT_COMPARED', 'NO_DIFFERENCE', null] as const).map((tested, i) => ({ ...ITEMS[0], code: `T-${i}`, name: `Item ${i}`, tested }))] };
        show();
        expect(byId('counts-to-conclude')!.textContent).toBe(
            locale === 'en'
                ? '2 test counts have no conclusion. 1 conclusion was given before the last change. 1 conclusion is not reviewed.'
                : '2 контролни преброявания са без заключение. 1 заключение е дадено преди последната промяна. 1 заключение не е прегледано.',
        );
        all(words().testCount, 'inventory-table');
        for (const key of ['DIFFERENCE', 'TO_COUNT', 'NOT_COMPARED', 'NO_DIFFERENCE'] as const) all(words().tested[key], 'inventory-table');
        noKeys();
        cleanup();

        answers[READINESS] = view({ counts: { all: 1, withoutConclusion: 0, conclusionOutOfDate: 0, notReviewed: 0 } });
        show();
        expect(byId('counts-to-conclude')).toBeNull();
    });

    it('says what the newest valuation of the list found, and leads to the valuations', () => {
        const nothing = { items: 0, amount: '0' };
        show();
        expect(byId('inventory-valuation')).toBeNull();
        expect(byId('inventory-valuations')!.getAttribute('href')).toBe('/t/acme/audits/inventory/valuation?audit=a-1');
        cleanup();
        answers[READINESS] = view({
            lists: [list({ valuation: { id: 'r-1', number: 3, someGroups: false, tested: { all: { items: 40, value: '100000' }, selling: { items: 30, value: '75000' }, purchases: null, ownRows: 60 }, found: { ABOVE_SELLING_PRICE: { items: 2, amount: '461' }, ABOVE_LAST_PURCHASE: nothing, DOES_NOT_MULTIPLY: nothing }, notTested: { items: 7, value: '25000', unknown: 0 }, conclusion: 'none' } })],
            valuations: { all: 1, withoutConclusion: 1, conclusionOutOfDate: 0, notReviewed: 0 },
        });
        show();
        all(locale === 'en' ? '461.00 EUR' : '461,00 EUR', 'inventory-valuation');
        all('7', 'inventory-valuation');
        expect(byId('inventory-valuation')!.querySelector('a')!.getAttribute('href')).toBe('/t/acme/audits/inventory/valuation/r-1');
        all('1', 'valuations-to-conclude');
        noKeys();
    });

    it('leads to the test counts of the audit, with or without a list', () => {
        const href = '/t/acme/audits/inventory/counts?audit=a-1';
        show();
        expect(byId('inventory-counts')!.getAttribute('href')).toBe(href);
        fireEvent.click(byId('inventory-readiness-open')!);
        expect(byId('inventory-ready-counts')!.getAttribute('href')).toBe(href);
        cleanup();
        answers[READINESS] = view({ lists: [], withoutList: INVENTORY_PROCEDURES.map((procedure) => ({ procedure, why: 'NO_STOCK_LIST', without: [] })) });
        show();
        expect(byId('inventory-counts')!.getAttribute('href')).toBe(href);
    });

    it('asks for a balance, and says what of it is missing', async () => {
        show();
        fireEvent.click(byId('inventory-record-balance')!);
        fireEvent.click(byId('inventory-balance-save')!);
        const dialog = screen.getByRole('dialog');
        for (const need of [words().ledger.need.accounts, words().ledger.need.balance, words().ledger.need.readFrom]) expect(dialog.textContent).toContain(need);
        noKeys();
    });

    it('has the words of every request it can start', () => {
        for (const ask of INVENTORY_ASKS) {
            expect(words().asked[ask].title.length).toBeLessThanOrEqual(200);
            expect(words().asked[ask].description).toMatch(/\.$/);
        }
        for (const look of REGISTER_LOOKS) expect(words().look[look]).toBeTruthy();
    });
});

describe('what the page does', () => {
    it('opens on the newest audit still open and the newest list that can be read', () => {
        answers[READINESS] = view({ lists: [list({ id: 'd-9', why: 'DATASET_NOT_SUMMARISED', label: 'Newest' }), list()] });
        show();
        all('Stock at year end', 'inventory-about-list');
        expect(asked).toContain(FIRST);
        expect(byId('inventory-list')).not.toBeNull();
    });

    it('searches, orders and filters at the server, and keeps the order in the address', () => {
        window.history.replaceState(null, '', '/t/acme/audits/inventory?q=ket&look=BELOW_ZERO&group=%3DKitchen');
        show();
        expect(asked.at(-1)).toBeDefined();
        expect(asked).toContain('/audits/inventory/items?datasetId=d-1&order=code&q=ket&look=BELOW_ZERO&group=%3DKitchen');
        fireEvent.click(screen.getByRole('radio', { name: words().order.value }));
        expect(new URLSearchParams(window.location.search).get('order')).toBe('value');
        expect(asked).toContain('/audits/inventory/items?datasetId=d-1&order=value&q=ket&look=BELOW_ZERO&group=%3DKitchen');
    });

    it('offers the names of a long list when they were left out, and asks once more for them', () => {
        const path = `${FIRST}&q=kettle`;
        window.history.replaceState(null, '', '/t/acme/audits/inventory?q=kettle');
        answers[path] = { items: [], nextAfter: null, narrow: false, namesLeftOut: true, lookAlikes: false };
        show();
        expect(asked).not.toContain(`${path}&names=1`);
        fireEvent.click(byId('inventory-search-names')!);
        expect(asked).toContain(`${path}&names=1`);
    });

    describe('while what was asked for next is on its way', () => {
        const OTHER = [READINESS, '/audits/inventory/facets?datasetId=d-2', '/audits/inventory/items?datasetId=d-2&order=code'] as const;
        beforeEach(() => {
            answers[READINESS] = view({ lists: [list(), list({ id: 'd-2', label: 'Shop', contentHash: 'h2', lines: 2 })] });
        });
        const other = () => {
            fireEvent.click(byId('inventory-list')!);
            fireEvent.click(screen.getByText(/^Shop, /));
            all('Shop', 'inventory-about-list');
        };

        it('shows nothing of the list before it: no items, no count, and nothing to go on from', () => {
            show();
            expect(byId('inventory-more')).not.toBeNull();
            other();
            expect(asked).toEqual(expect.arrayContaining([...OTHER]));
            expect(document.body.textContent).not.toContain('Kettle');
            expect(byId('inventory-about-list')!.textContent).not.toMatch(/40.?800/);
            expect(byId('inventory-more')).toBeNull();
        });

        it('says that the items could not be counted, rather than the count of another list', () => {
            failures[OTHER[1]] = Object.assign(new Error('409'), { status: 409, details: { reason: 'SEARCH_TOO_SLOW' } });
            show();
            other();
            all(words().notCounted, 'inventory-about-list');
            expect(byId('inventory-about-list')!.textContent).not.toMatch(/40.?800/);
        });

        it('offers no “show more” that would go on from where the old question ended', () => {
            show();
            fireEvent.click(screen.getByRole('radio', { name: words().order.value }));
            expect(asked).toContain('/audits/inventory/items?datasetId=d-1&order=value');
            expect(byId('inventory-more')).toBeNull();
        });
    });

    it('opens an item from its name, which is a button in the table', () => {
        show();
        // The table is not drawn as cards in this test, so this is what a laptop shows.
        const name = screen.getByRole('button', { name: 'Kettle' });
        expect(name.tagName).toBe('BUTTON');
        fireEvent.click(name);
        expect(new URLSearchParams(window.location.search).get('item')).toBe('K-1');
        expect(asked).toContain('/audits/inventory/item?datasetId=d-1&code=K-1');
    });

    it('keeps the audit and the list in the address though nobody chose them, so a link opens the same one later', () => {
        answers[READINESS] = view({ lists: [list(), list({ id: 'd-0', label: 'Older' })] });
        show({ initialOrder: 'value' });
        const at = new URLSearchParams(window.location.search);
        expect([at.get('audit'), at.get('list'), at.get('order')]).toEqual(['a-1', 'd-1', 'value']);
    });

    it('asks again by itself only for what will come by itself', () => {
        const every = (why: NotEnough) => {
            answers[READINESS] = view({ lists: [list({ why })] });
            show();
            cleanup();
            return intervals[READINESS]! > 0;
        };
        expect([every('DATASET_NOT_SUMMARISED'), every('DATASET_SUMMARY_FAILED')]).toEqual([true, false]);
        show();
        expect(screen.getByText(words().empty.failedTitle)).toBeTruthy();
        expect(screen.getByRole('link', { name: words().empty.toList }).getAttribute('href')).toBe('/t/acme/audits/datasets/d-1');
    });

    it('takes the reader from the rows without a value to those items', () => {
        answers[READINESS] = view({ lists: [list({ linesWithoutValue: 4 })] });
        show();
        fireEvent.click(byId('inventory-show-missing')!);
        expect(asked).toContain(`${FIRST}&look=COST_MISSING`);
    });

    it('asks the client for prices also where the list’s own arithmetic is enough', () => {
        answers[READINESS] = view({ lists: [list({ readiness: [{ procedure: 'VALUATION', why: null, without: ['NO_PRICE_TO_COMPARE'] }] })] });
        show();
        fireEvent.click(byId('inventory-readiness-open')!);
        all(words().without.NO_PRICE_TO_COMPARE, 'inventory-ready-VALUATION');
        expect(byId('inventory-ask-VALUATION')!.getAttribute('href')).toContain('ask=PRICES');
    });

    it('says of an audit that is over why nothing can be added, and gives no advice that cannot be followed', () => {
        const over = (status: string) => {
            answers[READINESS] = view({ audit: { id: 'a-1', title: 'FY2025', status }, closed: true, can: { record: false, import: false, request: false }, lists: [list({ readiness: [{ procedure: 'COUNT', why: 'DATASET_LINES_REMOVED', without: [] }] })] });
            show();
            fireEvent.click(byId('inventory-readiness-open')!);
            const said = [byId('inventory-closed')!.textContent, document.body.textContent!.includes(words().why.DATASET_LINES_REMOVED)];
            cleanup();
            return said;
        };
        expect(over('COMPLETED')).toEqual([words().closed.COMPLETED, false]);
        // A cancelled audit is never opened again.
        expect(over('CANCELLED')).toEqual([words().closed.CANCELLED, false]);
        answers[READINESS] = view({ closed: true, can: { record: false, import: false, request: false }, lists: [], withoutList: [{ procedure: 'COUNT', why: 'NO_STOCK_LIST', without: [] }] });
        show();
        expect(document.body.textContent).toContain(words().empty.withoutListClosed);
        expect(document.body.textContent).not.toContain(words().empty.withoutListRead);
    });

    it('tells two lists of one name and day apart: which has no rows, and when each was imported', () => {
        const removed = { at: '2027-01-01T00:00:00.000Z', file: null, againId: 'd-1' };
        const names = (lists: StockListView[]) => {
            answers[READINESS] = view({ lists });
            show();
            fireEvent.click(byId('inventory-list')!);
            const found = screen.getAllByRole('option').map(({ textContent }) => textContent!);
            cleanup();
            return found;
        };
        const two = names([list(), list({ id: 'd-0', rowsRemoved: removed })]);
        expect(two.map((name) => name.includes(en.auditDatasets.list.rowsRemoved))).toEqual([false, true]);
        const same = names([list({ importedAt: '2026-01-12T09:00:00.000Z' }), list({ id: 'd-0' })]);
        expect(new Set(same).size).toBe(2);
    });

    it('says when codes were found by letters that look the same', () => {
        window.history.replaceState(null, '', '/t/acme/audits/inventory?q=A-1');
        answers[`${FIRST}&q=A-1`] = { items: ITEMS, nextAfter: null, narrow: false, namesLeftOut: false, lookAlikes: true };
        show();
        all('A-1', 'inventory-look-alikes');
    });

    it('names a search that took too long', () => {
        delete answers[FIRST];
        failures[FIRST] = Object.assign(new Error('409'), { status: 409, code: 'CONFLICT', details: { reason: 'SEARCH_TOO_SLOW' } });
        show();
        expect(document.body.textContent).toContain(words().refused.SEARCH_TOO_SLOW);
    });

    it('takes a missing file to a new request with its words, and comes back', () => {
        answers[READINESS] = view({ lists: [list({ readiness: [{ procedure: 'VALUATION', why: 'NO_PRICE_TO_COMPARE', without: [] }] })] });
        show();
        fireEvent.click(byId('inventory-readiness-open')!);
        const url = new URL(byId('inventory-ask-VALUATION')!.getAttribute('href')!, 'https://x');
        expect([url.pathname, url.searchParams.get('audit'), url.searchParams.get('ask'), url.searchParams.get('back')]).toEqual(['/t/acme/audits/requests/new', 'a-1', 'PRICES', '/t/acme/audits/inventory?audit=a-1&list=d-1']);
    });

    it('says how to have removed rows again: from the file, from the client, or from the list that has them', () => {
        const removed = (over: object) => {
            answers[READINESS] = view({ lists: [list({ rowsRemoved: { at: '2027-01-01T00:00:00.000Z', file: null, againId: null, ...over } })] });
            show();
        };
        removed({ file: { itemId: 'item-9' } });
        expect(byId('inventory-import-again')!.getAttribute('href')).toMatch(/item=item-9.*from=d-1|from=d-1.*item=item-9/);
        cleanup();
        removed({});
        expect(byId('inventory-ask-again')!.getAttribute('href')).toContain('ask=STOCK_LIST_AGAIN');
        cleanup();
        removed({ file: { itemId: 'item-9' }, againId: 'd-2' });
        expect([byId('inventory-import-again'), byId('inventory-ask-again')]).toEqual([null, null]);
        expect(byId('inventory-open-again')).not.toBeNull();
    });

    it('says when the request of the list was reopened after the import, and of the other lists of the balance', () => {
        const back = (number: number, id: string, label: string) => ({ dataset: { id, label }, request: { id: `rq-${number}`, number, title: 'Stock' }, state: 'SENT_BACK' as const, on: '2026-01-14T09:00:00.000Z', added: 0 });
        const { dataset: _own, ...own } = back(1, 'd-1', 'Stock at year end');
        answers[READINESS] = view({ lists: [list({ requestReopened: own })] });
        answers[LEDGER] = { balances: [balance({ requestsReopened: [back(1, 'd-1', 'Stock at year end'), back(2, 'd-2', 'Shop')] })] };
        show();
        // The list on the page once, and the balance's other list by its name.
        expect([...document.querySelectorAll('[id^="request-reopened"]')].map(({ id }) => id)).toEqual(['request-reopened', 'request-reopened-d-2']);
        all('R-1 (Stock)', 'request-reopened');
        all('Shop. ', 'request-reopened-d-2');
        noKeys();
    });

    it('offers nothing to record, import or ask for to somebody who only reads', () => {
        answers[READINESS] = view({ can: { record: false, import: false, request: false }, lists: [list({ readiness: [{ procedure: 'VALUATION', why: 'NO_PRICE_TO_COMPARE', without: [] }], rowsRemoved: { at: '2027-01-01T00:00:00.000Z', file: { itemId: 'i' }, againId: null } })] });
        show();
        fireEvent.click(byId('inventory-readiness-open')!);
        for (const id of ['inventory-record-balance', 'inventory-import', 'inventory-ask-VALUATION', 'inventory-import-again', 'inventory-ask-again']) expect([id, byId(id)]).toEqual([id, null]);
    });

    it('has one primary button at most: the one act that a missing list or an open window waits for', () => {
        const NONE = INVENTORY_PROCEDURES.map((procedure) => ({ procedure, why: 'NO_STOCK_LIST' as const, without: [] }));
        const seen = (over: Partial<InventoryReadinessView>, balances: LedgerBalanceView[] = []) => {
            answers[READINESS] = view(over);
            answers[LEDGER] = { balances };
            show();
            const found = primaries();
            cleanup();
            return found;
        };
        expect(seen({})).toEqual([]);
        expect(seen({}, [balance()])).toEqual([]);
        expect(seen({ lists: [], withoutList: NONE })).toEqual([en.auditDatasets.importAction]);
        expect(seen({ lists: [list({ why: 'DATASET_NOT_SUMMARISED' })] })).toEqual([]);
        expect(seen({ lists: [list({ rowsRemoved: { at: '2027-01-01T00:00:00.000Z', file: { itemId: 'i' }, againId: null } })] })).toEqual([]);
        answers[READINESS] = view();
        show();
        fireEvent.click(byId('inventory-record-balance')!);
        expect(primaries()).toEqual(['inventory-balance-save']);
    });
});

describe('recording a balance', () => {
    const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
    async function fill() {
        fireEvent.click(byId('inventory-record-balance')!);
        type('inventory-balance-accounts', '302');
        type('inventory-balance-amount', '2 512 000,00');
        type('inventory-balance-source', 'TB');
    }

    it('shows what was understood, and sends it once with one key', async () => {
        const bodies: Record<string, unknown>[] = [];
        let fail = true;
        global.fetch = jest.fn(async (_url: string, init: RequestInit) => {
            bodies.push(JSON.parse(String(init.body)));
            if (fail) throw new TypeError('Failed to fetch');
            return { ok: true, status: 201, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({}), text: async () => '{}' };
        }) as never;
        show();
        await fill();
        expect(screen.getByRole('dialog').textContent).toContain('2,512,000.00 EUR');
        expect(screen.getByRole('dialog').textContent).toContain('12,000.00 EUR lower');
        await act(async () => void fireEvent.click(byId('inventory-balance-save')!));
        await waitFor(() => expect(byId('inventory-balance-error')).not.toBeNull());
        fail = false;
        await act(async () => void fireEvent.click(byId('inventory-balance-save')!));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(bodies).toHaveLength(2);
        expect(bodies[0]).toEqual(bodies[1]);
        expect(bodies[0]).toMatchObject({ auditId: 'a-1', datasetIds: ['d-1'], balance: '2512000', accounts: '302', readFrom: 'TB', note: null });
        expect(mutate).toHaveBeenCalled();
    });

    it('offers the other lists of its day, and adds up the chosen ones', async () => {
        answers[READINESS] = view({ lists: [list({ total: '1500000' }), list({ id: 'd-2', label: 'Shop', contentHash: 'h2', total: '1000000' }), list({ id: 'd-3', label: 'November', contentHash: 'h3', day: '2025-11-30' })] });
        show();
        await fill();
        const dialog = screen.getByRole('dialog');
        expect(dialog.textContent).not.toContain('November');
        expect(dialog.textContent).toContain('1,012,000.00 EUR lower');
        fireEvent.click(byId('inventory-balance-list-d-2')!);
        expect(dialog.textContent).toContain('12,000.00 EUR lower');
    });

    it('says which of the lists is not whole, and calls an equal total equal so far', async () => {
        answers[READINESS] = view({ lists: [list({ total: '1500000' }), list({ id: 'd-2', label: 'Shop', contentHash: 'h2', total: '1012000', linesWithoutValue: 1 })] });
        show();
        await fill();
        fireEvent.click(byId('inventory-balance-list-d-2')!);
        const dialog = screen.getByRole('dialog');
        const row = byId('inventory-balance-list-d-2')!.closest('label')!;
        expect(row.textContent).toContain('1 row has no value');
        expect(row.className).toContain('min-h-11');
        expect(dialog.textContent).toContain('Equal so far, but 1 row has no value');
        expect(dialog.textContent).not.toContain(words().ledger.agrees);
    });

    it('brings what was written before to a correction, and says what to do with a trial balance in leva', () => {
        answers[LEDGER] = { balances: [balance({ note: 'Goods on the way' })] };
        show();
        fireEvent.click(byId('inventory-balance-details')!);
        fireEvent.click(byId('inventory-record-balance')!);
        expect([(byId('inventory-balance-accounts') as HTMLInputElement).value, (byId('inventory-balance-note') as HTMLTextAreaElement).value]).toEqual(['302, 303', 'Goods on the way']);
        expect(screen.getByRole('dialog').textContent).toContain('1.95583');
        cleanup();
        answers[READINESS] = view({ lists: [list({ day: '2026-12-31' })] });
        answers[LEDGER] = { balances: [] };
        show();
        fireEvent.click(byId('inventory-record-balance')!);
        expect(screen.getByRole('dialog').textContent).not.toContain('1.95583');
    });
});
