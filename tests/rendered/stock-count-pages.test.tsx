/**
 * The pages of a test count at the desk (Infleqt Audit 7b), in both languages: the
 * list, the form of a draw and the count itself.
 *
 *   - no words are missing, in any state the pages have, and none has a long dash;
 *   - the form says what a draw would give before it is made, and sends what was read;
 *   - every draw from the same list is on the page, and how to repeat this one;
 *   - each save of a place is a new record after the one it began with;
 *   - one button is the primary one.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory/counts',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
}));
let answers: Record<string, unknown>;
let failing: string | null;
const mutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => ({ data: key ? answers[key] : undefined, isLoading: key !== null && !(key in answers), error: key !== null && key === failing ? new Error('no answer') : undefined, mutate }),
}));

import { CountsClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/counts/CountsClient';
import { NewCountClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/counts/new/NewCountClient';
import { CountDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/CountDetailClient';
import { SET_ASIDE_CODES } from '@/lib/audit-inventory/count';
import { bookLine, countView, sheetView } from '../helpers/stock-count';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const words = () => (mockLocale === 'en' ? en : bg).auditInventoryCount;
const byId = (id: string) => document.getElementById(id);
const press = (id: string) => fireEvent.click(byId(id)!);
const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
const said = () => document.body.textContent!.replace(/[\u00a0\u202f]/g, ' ');
/** A word that is not there is shown as the way to it. */
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/audit(?:Inventory|Datasets)(?:Count)?\./);
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);

const COUNTS = '/audits/inventory/counts?auditId=a-1';
const READINESS = '/audits/inventory/readiness?auditId=a-1';
const PLACES = '/audits/inventory/places?datasetId=d-1';
const stock = (over: object = {}) => ({
    id: 'd-1', label: 'Stock at year end', day: '2025-12-31', currency: 'EUR', total: '2500000', lines: 41_200, linesWithoutValue: 0, why: null, contentHash: 'c0ffee', fileKey: '["feed01",null]', importedAt: '2026-01-10T09:00:00.000Z', rowsRemoved: null,
    readiness: [{ procedure: 'COUNT', why: null, without: [] }], ...over,
});
const canBeDrawn = (over: object = {}) => ({
    byPlace: true, cut: false, drawable: { units: 38_000, value: '2500000' },
    places: [{ place: '', lines: 4, value: '10', linesWithoutValue: 0, drawable: { units: 4, value: '10' } }, { place: 'Main hall', lines: 900, value: '20000', linesWithoutValue: 0, drawable: { units: 800, value: '45000' } }, { place: 'Yard', lines: 20, value: null, linesWithoutValue: 1, drawable: { units: 0, value: '0' } }], ...over,
});
const readiness = (over: object = {}) => ({ audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, lists: [stock()], withoutList: [{ procedure: 'COUNT', why: 'NO_STOCK_LIST', without: [] }], can: { record: true, import: true, request: true }, ...over });
const counts = (over: object = {}) => ({ audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, counts: [], can: { start: true }, ...over });

let sent: { url: string; method: string; body: Record<string, unknown> }[];
let reply: (body: Record<string, unknown>) => { status: number; json: unknown };

beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/t/acme/audits/inventory/counts');
    mockLocale = 'en';
    sent = [];
    failing = null;
    reply = () => ({ status: 200, json: countView() });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
        const { status, json } = reply(sent.at(-1)!.body);
        return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), headers: new Headers({ 'content-type': 'application/json' }) };
    }) as never;
    answers = {
        '/audits': { rows: [{ id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }], truncated: false },
        [COUNTS]: counts(),
        [READINESS]: readiness(),
        [PLACES]: canBeDrawn(),
        '/audits/inventory/counts/c-1': countView(),
        '/audits/inventory/counts/c-1/sheet': sheetView(),
    };
});
afterEach(cleanup);

it('has no long dash in the words of a count, in either language', () => {
    expect(JSON.stringify([en.auditInventoryCount, bg.auditInventoryCount])).not.toMatch(/[–—]/);
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('lists the counts with their state, and has words when there is none', () => {
        const { lines: _lines, draws: _draws, ...one } = countView();
        const states = [
            counts(),
            counts({ can: { start: false } }),
            counts({ closed: true, can: { start: false }, audit: { id: 'a-1', title: 'FY2025', status: 'CANCELLED' } }),
            counts({
                closed: true, can: { start: false }, audit: { id: 'a-1', title: 'FY2025', status: 'COMPLETED' },
                counts: [one, { ...one, id: 'c-3', number: 3, method: 'NO_LIST', list: null, drawsFromList: 0, progress: { all: 0, toCount: 0, counted: 0, notCounted: 0, withdrawn: 0 } }, { ...one, id: 'c-4', number: 4, method: 'RANDOM', progress: { all: 2, toCount: 0, counted: 2, notCounted: 0, withdrawn: 0 } }, { ...one, id: 'c-5', number: 5, setAside: { at: one.drawnAt, by: one.drawnBy, code: 'WRONG_LIST', note: null } }],
            }),
        ];
        for (const state of states) {
            answers[COUNTS] = state;
            render(<CountsClient tenantSlug="acme" initialAuditId="a-1" />);
            noKeys();
            expect(primaries().length).toBeLessThanOrEqual(1);
            if (state === states[3]) for (const key of ['setAside', 'empty', 'counting', 'counted'] as const) expect(said()).toContain(words().state[key]);
            cleanup();
        }
        answers['/audits'] = { rows: [], truncated: false };
        render(<CountsClient tenantSlug="acme" />);
        noKeys();
    });

    it('says of each count how far its conclusion is, and how many need one', () => {
        const { lines: _lines, draws: _draws, ...one } = countView();
        const given = (outOfDate: boolean, reviewed: boolean) => ({ at: one.drawnAt, by: one.drawnBy, outOfDate, reviewed: reviewed ? { at: one.drawnAt, by: one.drawnBy } : null });
        const states = [null, given(true, true), given(false, false), given(false, true)];
        answers[COUNTS] = counts({
            closed: true, can: { start: false }, audit: { id: 'a-1', title: 'FY2025', status: 'COMPLETED' },
            // The last was set aside: nobody has to conclude it.
            counts: [...states.map((conclusion, i) => ({ ...one, id: `c-${i}`, number: i + 1, setAside: null, conclusion })), { ...one, id: 'c-9', number: 9, conclusion: null, setAside: { at: one.drawnAt, by: one.drawnBy, code: 'WRONG_LIST', note: null } }],
        });
        render(<CountsClient tenantSlug="acme" initialAuditId="a-1" />);
        const { state } = words().conclusion;
        for (const key of ['none', 'outOfDate', 'notReviewed', 'reviewed'] as const) expect(said().split(state[key]).length - 1).toBe(1);
        expect(document.getElementById('counts-to-conclude')!.textContent).toBe(
            locale === 'en'
                ? '1 test count has no conclusion. 1 conclusion was given before the last change. 1 conclusion is not reviewed.'
                : '1 контролно преброяване е без заключение. 1 заключение е дадено преди последната промяна. 1 заключение не е прегледано.',
        );
        noKeys();
    });

    it('says what a draw would give before it is made, and warns when it is too few', async () => {
        render(<NewCountClient tenantSlug="acme" initialAuditId="a-1" />);
        noKeys();
        expect(primaries()).toEqual(['count-start']);
        type('count-tolerable', locale === 'en' ? '30 000' : '30 000,00');
        // 2,500,000 / (30,000 / 3.00) = 250.
        expect(byId('count-estimate')!.textContent).toContain('250');
        expect(byId('count-estimate')!.textContent!.replace(/[\u00a0\u202f]/g, ' ')).toContain(locale === 'en' ? '10,000.00 EUR' : '10 000,00 EUR');
        press('count-size-NUMBER');
        type('count-asked', '60');
        expect(byId('count-estimate')!.textContent).toContain('60');
        // By value an item can be drawn twice, so 60 asked for can be fewer to count. At random they are 60.
        const fewer = locale === 'en' ? 'There can be fewer lines: an item can be drawn twice, and it is then one line that stands for both.' : 'Редовете може да са по-малко: един артикул може да бъде изтеглен два пъти и тогава е един ред, който се отнася и за двата пъти.';
        expect(said()).toContain(fewer);
        noKeys();
        press('count-method-RANDOM');
        expect(said()).not.toContain(fewer);
        expect(byId('count-tolerable')).toBeNull();
        expect(byId('count-estimate')!.textContent).toBe('');
        noKeys();
        press('count-source-NONE');
        expect(byId('count-asked')).toBeNull();
        noKeys();
    });

    it('says why a list cannot be drawn from, and in what order places are missing', () => {
        const lists = [
            { lists: [], withoutList: [{ procedure: 'COUNT', why: 'NO_STOCK_LIST', without: [] }] },
            { lists: [stock({ readiness: [{ procedure: 'COUNT', why: 'DATASET_LINES_REMOVED', without: [] }] })] },
            { lists: [stock({ total: null, currency: null, readiness: [{ procedure: 'COUNT', why: null, without: ['STOCK_VALUE_MISSING', 'NO_PLACE_COLUMN'] }] })] },
            { closed: true, can: { record: false, import: false, request: false } },
            { can: { record: false, import: false, request: false } },
        ];
        for (const over of lists) {
            answers[READINESS] = readiness(over);
            render(<NewCountClient tenantSlug="acme" initialAuditId="a-1" />);
            noKeys();
            cleanup();
        }
    });

    it('shows a count with its lines beside the book, in every state', () => {
        const aside = SET_ASIDE_CODES.map((code) => countView({ setAside: { at: '2025-12-31T08:00:00.000Z', by: { id: 'u-1', name: null }, code, note: 'It rained' }, can: { count: false, setAside: false, print: true } }));
        const lines = [bookLine({ basis: 'PICKED', state: 'NOT_COUNTED', place: '' }), ...(['YES', 'OTHER_PLACE', 'NO', 'NO_LIST'] as const).map((inList, i) => bookLine({ id: `f-${i}`, basis: 'FLOOR', inList, code: null, state: 'WITHDRAWN', bookQuantity: null, bookValue: null }))];
        const shown = [
            countView(), ...aside, countView({ lines }), countView({ lines: [], progress: { all: 0, toCount: 0, counted: 0, notCounted: 0, withdrawn: 0 } }),
            countView({ closed: true, audit: { id: 'a-1', title: 'FY2025', status: 'COMPLETED' }, can: { count: false, setAside: false, print: true }, newerList: { datasetId: 'd-9', label: 'Newer stock', importedAt: '2026-02-01T09:00:00.000Z' } }),
            countView({ method: 'NO_LIST', list: null, draw: null, draws: [], drawsFromList: 0 }),
        ];
        for (const one of shown) {
            answers['/audits/inventory/counts/c-1'] = one;
            for (const tab of ['lines', 'results', 'places', 'draw']) {
                render(<CountDetailClient tenantSlug="acme" countId="c-1" initialTab={tab} />);
                noKeys();
                expect(primaries()).toEqual(one.can.count ? ['count-enter'] : []);
                cleanup();
            }
        }
    });

    it('says how it was drawn, with every draw from the same list and the steps to repeat it', () => {
        render(<CountDetailClient tenantSlug="acme" countId="c-1" initialTab="draw" />);
        for (const fact of ['feed01', 'c0ffee', 'stock.csv', 'The hall was closed', 'First try']) expect(said()).toContain(fact);
        expect(byId('count-recipe')!.textContent).toContain(locale === 'en' ? 'INT(ROUND((R - 4000.5) * 1000000, 0) / 10000000000)' : 'INT(ROUND((R - 4000,5) * 1000000; 0) / 10000000000)');
        expect(within(byId('count-hits-table')!).getAllByText('K-100').length).toBeGreaterThan(0);
        expect([...document.querySelectorAll<HTMLAnchorElement>('#count-all-draws a')].map((a) => a.getAttribute('href'))).toEqual(['/t/acme/audits/inventory/counts/c-0']);
        cleanup();

        const drawn = countView().draw!;
        answers['/audits/inventory/counts/c-1'] = countView({ method: 'RANDOM', places: ['Main hall', ''], draw: { ...drawn, byPlace: false, tolerable: null, certainty: null, factor: null, asked: 25, sizeReason: 'Small store', rounds: [], interval: null, startAt: null, seed: 'abc123', leftOut: [] } });
        render(<CountDetailClient tenantSlug="acme" countId="c-1" initialTab="draw" />);
        noKeys();
        expect(byId('count-recipe')!.textContent).toContain('abc123');
        expect(byId('count-recipe')!.textContent).toContain('25');
        expect(byId('count-hits-table')).toBeNull();
        cleanup();

        // Everything was certain: there is no start to repeat.
        answers['/audits/inventory/counts/c-1'] = countView({ draw: { ...drawn, asked: 30, sizeReason: 'Few items', startAt: null, leftOut: [{ reason: 'SEVERAL_UNITS', units: 1, value: '5' }, { reason: 'QUANTITY_NOT_POSITIVE', units: 2, value: null }, { reason: 'VALUE_NOT_POSITIVE', units: 1, value: '-1' }] } });
        render(<CountDetailClient tenantSlug="acme" countId="c-1" initialTab="draw" />);
        noKeys();
        expect(byId('count-recipe')!.textContent).not.toContain('INT(');
    });

    it('shows and records what was seen in a place', async () => {
        const memo = (['ORDER_AND_COMMISSION', 'INSTRUCTIONS_FOLLOWED', 'MOVEMENT_STOPPED', 'GOODS_OF_OTHERS_APART', 'GOODS_KEPT_ELSEWHERE', 'DAMAGED_GOODS_SEEN', 'LISTS_SIGNED_ON_THE_SPOT', 'EVERY_PLACE_OPEN'] as const).map((question, i) => ({ question, answer: i === 0 ? ('NO' as const) : null, note: i === 0 ? 'Only told' : null }));
        answers['/audits/inventory/counts/c-1/sheet'] = sheetView({ placeRecords: [{ place: 'Main hall', number: 4, lastReceiptNo: 'R-77', lastIssueNo: null, notBookedYet: null, countedByNames: 'Ivan', attendedByNames: null, memo, dayCorrected: { countedOn: '2025-12-29', countMoment: 'START_OF_DAY', at: '2025-12-30T12:00:00.000Z' }, recordedBy: { id: 'u-1', name: 'Ana' }, recordedAt: '2025-12-30T12:00:00.000Z' }] });
        reply = () => ({ status: 409, json: { error: { message: 'an English sentence', details: { reason: 'COUNT_CHANGED' } } } });
        render(<CountDetailClient tenantSlug="acme" countId="c-1" initialTab="places" />);
        for (const fact of ['R-77', 'Ivan', 'Only told']) expect(said()).toContain(fact);
        noKeys();
        const [, hall] = screen.getAllByTestId('count-place');
        fireEvent.click(within(hall!).getByText(words().place.change));
        noKeys();
        expect((byId('count-place-lastReceiptNo') as HTMLInputElement).value).toBe('R-77');
        type('count-place-lastIssueNo', ' I-9 ');
        press('count-place-other-day');
        press('count-place-save');
        await waitFor(() => expect(byId('count-place-error')!.textContent).toBe(words().refused.COUNT_CHANGED));
        press('count-place-save');
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[0]!.url).toBe('/api/t/acme/audits/inventory/counts/c-1/places');
        expect(sent[0]!.body).toMatchObject({ place: 'Main hall', after: 4, lastReceiptNo: 'R-77', lastIssueNo: 'I-9', correctDay: { countedOn: '2025-12-29', countMoment: 'START_OF_DAY' } });
        expect((sent[0]!.body.memo as unknown[])[0]).toEqual({ question: 'ORDER_AND_COMMISSION', answer: 'NO', note: 'Only told' });
        // The same record again is the same request.
        expect(sent[1]!.body.commandKey).toBe(sent[0]!.body.commandKey);
        expect((byId('count-place-lastIssueNo') as HTMLInputElement).value).toBe(' I-9 ');
    });

    it('sets a count aside with why, and another reason needs words', async () => {
        render(<CountDetailClient tenantSlug="acme" countId="c-1" />);
        press('count-set-aside');
        await waitFor(() => expect(byId('count-aside-save')).not.toBeNull());
        press('count-aside-save');
        expect(said()).toContain(words().refused.REMARK_NEEDED);
        press('count-aside-OTHER_REASON');
        press('count-aside-save');
        expect(said()).toContain(words().refused.NOTE_NEEDED);
        expect(sent).toEqual([]);
        type('count-aside-note', 'The hall was sold');
        press('count-aside-save');
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toMatchObject({ method: 'PATCH', url: '/api/t/acme/audits/inventory/counts/c-1', body: { setAside: { code: 'OTHER_REASON', note: 'The hall was sold' }, expectedVersion: 3 } });
        noKeys();
    });
});

describe('a place that somebody recorded meanwhile', () => {
    const memo = (['ORDER_AND_COMMISSION', 'INSTRUCTIONS_FOLLOWED', 'MOVEMENT_STOPPED', 'GOODS_OF_OTHERS_APART', 'GOODS_KEPT_ELSEWHERE', 'DAMAGED_GOODS_SEEN', 'LISTS_SIGNED_ON_THE_SPOT', 'EVERY_PLACE_OPEN'] as const).map((question) => ({ question, answer: null as 'NO' | null, note: null }));
    const record = (over: object = {}) => ({ place: 'Main hall', number: 4, lastReceiptNo: 'R-77', lastIssueNo: null, notBookedYet: null, countedByNames: 'Ivan', attendedByNames: null, memo, dayCorrected: null, recordedBy: { id: 'u-1', name: 'Ana' }, recordedAt: '2025-12-30T12:00:00.000Z', ...over });
    const SHEET = '/audits/inventory/counts/c-1/sheet';
    const begin = (newest: object) => {
        answers[SHEET] = sheetView({ placeRecords: [record()] });
        mutate.mockImplementation(async () => sheetView({ placeRecords: [record(newest)] }));
        reply = ({ after }) => (after === 5 ? { status: 200, json: record({ number: 6 }) } : { status: 409, json: { error: { message: 'an English sentence', details: { reason: 'COUNT_CHANGED' } } } });
        render(<CountDetailClient tenantSlug="acme" countId="c-1" initialTab="places" />);
        fireEvent.click(within(screen.getAllByTestId('count-place')[1]!).getByText(en.auditInventoryCount.place.change));
        type('count-place-lastIssueNo', 'I-9');
        press('count-place-save');
    };
    afterEach(() => void mutate.mockReset());

    it('is shown with who and when, and nothing typed is lost: mine goes on top of theirs', async () => {
        const theirs = memo.map((line) => (line.question === 'MOVEMENT_STOPPED' ? { ...line, answer: 'NO' as const } : line));
        begin({ number: 5, lastReceiptNo: 'R-78', attendedByNames: 'Petar', memo: theirs, recordedBy: { id: 'u-2', name: 'Boris' } });
        await waitFor(() => expect(byId('count-place-newer')!.textContent).toMatch(/^Boris saved a newer record of this place on .*R-78.*Petar/));
        expect(sent).toHaveLength(1);
        expect((byId('count-place-lastIssueNo') as HTMLInputElement).value).toBe('I-9');
        expect(byId('count-place-save')!.textContent).toBe(en.auditInventoryCount.place.saveMine);
        press('count-place-save');
        await waitFor(() => expect(byId('count-place-form')).toBeNull());
        // What this person did not touch is not taken back to what it was.
        expect(sent[1]!.body).toMatchObject({ after: 5, lastIssueNo: 'I-9', lastReceiptNo: 'R-78', attendedByNames: 'Petar' });
        expect((sent[1]!.body.memo as unknown[])[2]).toMatchObject({ answer: 'NO' });
    });

    it('is not asked about when it was this person, and the answer was lost', async () => {
        begin({ number: 5, recordedBy: { id: 'u-1', name: 'Ana' } });
        await waitFor(() => expect(byId('count-place-form')).toBeNull());
        expect(sent.map(({ body }) => body.after)).toEqual([4, 5]);
        expect(sent[1]!.body.lastIssueNo).toBe('I-9');
    });
});

it('sends the draw as it was read, with one key for the same draw', async () => {
    answers[COUNTS] = counts({ counts: [countView()] });
    reply = () => ({ status: 409, json: { error: { message: 'an English sentence', details: { reason: 'DRAW_BUSY' } } } });
    render(<NewCountClient tenantSlug="acme" initialAuditId="a-1" />);
    const start = [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].at(-1)!;
    fireEvent.click(start);
    // Said at each answer, and nothing goes.
    for (const key of ['name', 'tolerable', 'redrawReason'] as const) expect(said()).toContain(en.auditInventoryCount.form.need[key]);
    expect(sent).toEqual([]);
    type('count-label', ' Year end ');
    type('count-tolerable', '30,000.50');
    type('count-redraw-reason', 'New list');
    fireEvent.click(start);
    await waitFor(() => expect(said()).toContain(en.auditInventoryCount.refused.DRAW_BUSY));
    reply = () => ({ status: 200, json: countView({ id: 'c-9' }) });
    fireEvent.click(start);
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    expect(sent[0]!.body).toMatchObject({ auditId: 'a-1', label: 'Year end', countMoment: 'END_OF_DAY', draw: { method: 'VALUE', datasetId: 'd-1', places: [], redrawReason: 'New list', tolerable: '30000.5', certainty: 95, asked: null, sizeReason: null } });
    expect(sent[1]!.body.commandKey).toBe(sent[0]!.body.commandKey);
    expect(String(mockPush.mock.calls[0]![0])).toBe('/t/acme/audits/inventory/counts/c-9');
});

describe('the estimate of a draw', () => {
    const estimated = (tolerable: string, asked?: string) => {
        render(<NewCountClient tenantSlug="acme" initialAuditId="a-1" />);
        type('count-tolerable', tolerable);
        if (asked) {
            press('count-size-NUMBER');
            type('count-asked', asked);
        }
        const text = byId('count-estimate')!.textContent!.replace(/[\u00a0\u202f]/g, ' ');
        cleanup();
        return text;
    };

    it('is of what can be drawn, not of the total, which goods below zero lower', () => {
        // The list adds up to 300,000 and 900,000 of it can be drawn: 60 lines are too few, not enough.
        answers[READINESS] = readiness({ lists: [stock({ total: '300000' })] });
        answers[PLACES] = canBeDrawn({ drawable: { units: 38_000, value: '900000' } });
        expect(estimated('30000')).toMatch(/^Up to 90 lines\..*At 95%, with no error found, they are enough to say the books are not too high by more than 30,000\.00 EUR/);
        expect(estimated('30000', '60')).toMatch(/^At 95%, 60 lines may not be enough for 30,000\.00 EUR/);
        expect(estimated('30000', '90')).toMatch(/90 lines are enough to say the books are not too high by more than 30,000\.00 EUR/);
        answers[PLACES] = canBeDrawn({ drawable: { units: 0, value: '0' } });
        expect(estimated('30000')).toBe(en.auditInventoryCount.form.nothingByValue);
    });

    it('waits for the list to be read, also of one that names no places, and says when it could not be', () => {
        answers[READINESS] = readiness({ lists: [stock({ readiness: [{ procedure: 'COUNT', why: null, without: ['NO_PLACE_COLUMN'] }] })] });
        answers[PLACES] = canBeDrawn({ byPlace: false, places: [] });
        expect(estimated('30000')).toMatch(/^Up to 250 lines/);
        delete answers[PLACES];
        expect(estimated('30000')).toBe(en.auditInventoryCount.form.reading);
        failing = PLACES;
        expect(estimated('30000')).toBe(en.auditInventoryCount.form.estimateFailed);
    });
});

it('asks why it is drawn again also when the client’s file was read as another day', () => {
    const drawn = countView();
    answers[COUNTS] = counts({ counts: [{ ...drawn, list: { ...drawn.list!, contentHash: 'another' } }] });
    render(<NewCountClient tenantSlug="acme" initialAuditId="a-1" />);
    expect(byId('count-drawn-before')!.textContent).toContain('2. Main hall at year end');
    cleanup();
    answers[COUNTS] = counts({ counts: [{ ...drawn, list: { ...drawn.list!, contentHash: 'another', fileKey: 'another' } }] });
    render(<NewCountClient tenantSlug="acme" initialAuditId="a-1" />);
    expect(byId('count-drawn-before')).toBeNull();
});

describe('what a draw can say', () => {
    const drawTab = (over: object = {}, more: object = {}) => {
        const one = countView();
        answers['/audits/inventory/counts/c-1'] = { ...one, ...more, draw: { ...one.draw!, ...over } };
        render(<CountDetailClient tenantSlug="acme" countId="c-1" initialTab="draw" />);
        noKeys();
        return byId('count-shows')?.textContent ?? null;
    };

    it('is its last step times the factor, for what was drawn from, and says when that is too much', () => {
        expect(drawTab()).toContain('At 95%, with no error found in 2 lines, the books are not too high by more than 30,000.00 EUR. That is of what was drawn from: 1,200 items, 2,500,000.00 EUR.');
        expect(byId('count-limit-above')).toBeNull();
        expect(byId('count-left-out')!.textContent).toContain('The sample says nothing about these.');
        expect(said()).not.toContain(en.auditInventoryCount.draw.placesHint);
        cleanup();
        drawTab({ interval: '10000.01', asked: 60, sizeReason: 'x' }, { places: ['Main hall'] });
        expect(byId('count-limit-above')!.textContent).toMatch(/not too high by more than 30,000\.03 EUR.*This is more than the tolerable misstatement of 30,000\.00 EUR/);
        expect(said()).toContain(en.auditInventoryCount.draw.placesHint);
    });

    it('tells apart that everything was taken and that the largest used up the lines', () => {
        const round = { total: '100.02', asked: 2, interval: '50.00', taken: 2, takenValue: '100' };
        expect(drawTab({ startAt: null, populationUnits: 2, rounds: [round] })).toContain(en.auditInventoryCount.draw.limitAll);
        expect(said()).toContain(en.auditInventoryCount.draw.allCertain);
        cleanup();
        expect(drawTab({ startAt: null, populationUnits: 5, rounds: [round] })).toContain('Not drawn from: 3 items worth 0.02 EUR. The largest items used up the lines asked for.');
        expect(said()).toContain(en.auditInventoryCount.draw.usedUp);
        expect(said()).not.toContain(en.auditInventoryCount.draw.allCertain);
        cleanup();
        // Nothing left to chance has no seed either, whichever version it is.
        drawTab({ methodVersion: 2, seed: null, startAt: null, populationUnits: 5, rounds: [round] });
        expect(said()).toContain(en.auditInventoryCount.draw.usedUp);
        expect(byId('count-recipe')!.textContent).toContain(en.auditInventoryCount.recipe.hintValue);
        cleanup();
        // At random nothing is worked out.
        expect(drawTab({}, { method: 'RANDOM' })).toBeNull();
    });

    it('has one start for the whole list in version 1, and in version 2 a seed, a new start in each step and lines drawn twice', () => {
        const seed = '0123456789abcdef0123456789abcdef';
        const { repeats, hintSeed, hintValue, start } = { ...en.auditInventoryCount.draw, ...en.auditInventoryCount.recipe };
        // A list that repeats can still agree with the one step.
        expect(drawTab()).toContain(repeats);
        expect(said()).toContain('In the rest, the item whose running total first reaches 4,000.50, then 4,000.50 plus 10,000.00, and so on, was drawn.');
        expect(byId('count-recipe')!.textContent).toContain(hintValue);
        expect(byId('count-drawn-twice')).toBeNull();
        // Exact in both versions: what is certain is said apart, and a chance is one of being hit, not of being drawn.
        const { aboutValue } = en.auditInventoryCount.draw;
        expect(aboutValue).toBe('Items worth a whole step or more were taken for certain. In the rest, every cent of value had the same chance of being hit.');
        expect(said()).toContain(aboutValue);
        cleanup();
        const twice = [bookLine({ hitAt: '9829.47', secondHitAt: '14544.71' }), bookLine({ id: 'l-2', code: 'K-200' })];
        expect(drawTab({ methodVersion: 2, seed }, { lines: twice })).not.toContain(repeats);
        expect(byId('count-draw-facts')!.textContent).toContain(seed);
        expect(byId('count-draw-facts')!.textContent).not.toContain(start);
        expect(byId('count-rounds')!.textContent).toContain('was cut into steps of 10,000.00. Each step has one hit, at a new random place in it.');
        expect(byId('count-drawn-twice')!.textContent).toBe('1 line was drawn twice, by the hits of two steps in a row. It is counted once, and in the figures it stands for both steps.');
        expect(byId('count-hits-table')!.textContent).toContain('9,829.47; 14,544.71');
        expect(byId('count-recipe')!.textContent).toContain(hintSeed);
        for (const part of [seed, 'divide it by 1000000', 'In step 0 it is at 4,000.5', 'COUNTIFS(H:H, ">"&P, H:H, "<="&R)']) expect(byId('count-recipe')!.textContent).toContain(part);
    });

    it('begins the steps at the client’s own rows and columns', () => {
        drawTab();
        const recipe = byId('count-recipe')!.textContent!;
        for (const fact of ['The headers are on row 3. The list is rows 4 to 1,204. 1 row outside it, such as a total, is no part of it.', 'column 4, “Pieces”', 'column 2, “Hall”', 'The value of a row is its Worth. Where that is empty, it is Pieces times Each, rounded to 6 decimals.', 'several blanks in a row one blank']) expect(recipe).toContain(fact);
        cleanup();
        const { reading } = countView().draw!;
        drawTab({ reading: { ...reading!, sheet: 'Halls', firstLine: 7, lastLine: null, leftOutBelow: 0, columns: reading!.columns.filter(({ field }) => field !== 'amount') } });
        for (const fact of ['Use the sheet “Halls”. The headers are on row 3. The list is from row 7 to the end.', 'The value of a row is Pieces times Each']) expect(byId('count-recipe')!.textContent).toContain(fact);
        expect(byId('count-recipe')!.textContent).not.toContain('no part of it');
        cleanup();
        drawTab({ reading: null });
        expect(byId('count-recipe')!.textContent).not.toContain('The headers');
    });
});

it('never estimates more lines than there are items to draw, when one is worth most of it', () => {
    answers[PLACES] = canBeDrawn({ drawable: { units: 12, value: '11859300' } });
    render(<NewCountClient tenantSlug="acme" initialAuditId="a-1" />);
    type('count-tolerable', '3000');
    expect(byId('count-estimate')!.textContent).toMatch(/^Up to 12 lines\./);
});

it('adds an item of the list by hand, by its place', async () => {
    render(<CountDetailClient tenantSlug="acme" countId="c-1" />);
    press('count-pick-open');
    press('count-pick-save');
    expect(said()).toContain(en.auditInventoryCount.pick.need);
    type('count-pick-code', 'X-1');
    press('count-pick-save');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: '/api/t/acme/audits/inventory/counts/c-1/lines', body: { basis: 'PICKED', code: 'X-1', place: '' } });
    await waitFor(() => expect(mutate).toHaveBeenCalled());
});
