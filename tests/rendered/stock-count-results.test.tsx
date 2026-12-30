/**
 * The results of a test count at the desk (Infleqt Audit 7b-2), in both languages:
 *
 *   - the figures, what is still open, and one sentence that is the auditor's to weigh;
 *   - the largest difference first, and a decision that speaks of the one on the screen;
 *   - a conclusion on what was read, a review by somebody else, and both said to be older
 *     once something was recorded after them;
 *   - evidence of the count and of one number of it;
 *   - no words are missing in any state, and one button is the primary one.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory/counts/c-1',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
}));
const mockUndo = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast, useToastWithUndo: () => mockUndo }));
const mockPieces = jest.fn();
let mockSaved: ((upload: object) => void) | null = null;
jest.mock('@/lib/upload/any-size', () => ({
    ...jest.requireActual('@/lib/upload/any-size'),
    goesInPieces: ({ name }: { name: string }) => name.startsWith('large'),
    sendInPieces: (...said: unknown[]) => mockPieces(...said),
    onUploadSaved: (listener: (upload: object) => void) => {
        mockSaved = listener;
        return () => undefined;
    },
}));
const mockSaveBlob = jest.fn();
jest.mock('@/lib/save-blob', () => ({ saveBlob: (...said: unknown[]) => mockSaveBlob(...said) }));

let mockAnswers: Record<string, unknown>;
/** Read again: what the server would say now. */
let mockNow: Record<string, unknown>;
const mockRead = jest.fn();
let mockPaint: (() => void) | null = null;
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => ({
        data: key ? mockAnswers[key] : undefined,
        isLoading: key !== null && !(key in mockAnswers),
        error: undefined,
        mutate: (next?: unknown) => {
            mockRead(key, next === undefined ? 'again' : 'given');
            if (key) mockAnswers[key] = next ?? mockNow[key] ?? mockAnswers[key];
            mockPaint?.();
            return Promise.resolve(key ? mockAnswers[key] : undefined);
        },
    }),
}));

import { CountDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/CountDetailClient';
import type { CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import type { CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { DECISION_CODES_OFFERED } from '@/lib/audit-inventory/results';
import { conclusionView, countView, openLines, resultEntry, resultLine, resultsView } from '../helpers/stock-count';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const words = () => (mockLocale === 'en' ? en : bg).auditInventoryCount;
const byId = (id: string) => document.getElementById(id);
const press = (id: string) => fireEvent.click(byId(id)!);
const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
const textOf = (el: Element | null) => (el?.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
const said = () => textOf(document.body);
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/audit(?:Inventory|Datasets)(?:Count)?\./);
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);
const money = (en_: string, bg_: string) => (mockLocale === 'en' ? en_ : bg_);

const COUNT = '/audits/inventory/counts/c-1';
const RESULTS = `${COUNT}/results`;
const DONE = { progress: { all: 3, toCount: 0, counted: 3, notCounted: 0, withdrawn: 0 } };
let sent: { url: string; method: string; body: unknown }[];
let reply: (url: string) => { status: number; json: unknown };

function Page() {
    const [, paint] = React.useReducer((n: number) => n + 1, 0);
    React.useEffect(() => {
        mockPaint = paint;
    }, [paint]);
    return <CountDetailClient tenantSlug="acme" countId="c-1" initialTab="results" />;
}
function open(results: Partial<CountResultsView> = {}, count: Partial<CountView> = DONE) {
    mockAnswers = { [COUNT]: countView(count), [RESULTS]: resultsView(results), '/evidence': { rows: [{ id: 'ev-1', title: 'Signed sheet' }, { id: 'ev-2', title: 'Letter' }], truncated: false } };
    mockNow = {};
    return render(<Page />);
}
/** The lines of the table, by code, in the order they stand. */
const codes = () => [...byId('count-results-table')!.querySelectorAll('tbody tr')].map((row) => /[AK]\d\d/.exec(textOf(row))?.[0] ?? null);
const openLine = (name: string) => fireEvent.click(within(byId('count-results-table')!).getAllByRole('button', { name })[0]!);
const refuse = (reason: string, more: object = {}) => ({ status: 409, json: { error: { message: 'an English sentence', details: { reason, ...more } } } });

beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState(null, '', '/t/acme/audits/inventory/counts/c-1?tab=results');
    Element.prototype.scrollIntoView = jest.fn();
    mockLocale = 'en';
    sent = [];
    reply = () => ({ status: 200, json: resultsView() });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? null) });
        const { status, json } = reply(String(url));
        return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), blob: async () => new Blob(['x']), headers: new Headers({ 'content-type': 'application/json', 'content-disposition': 'attachment; filename="count.xlsx"' }) };
    }) as never;
});
afterEach(() => {
    cleanup();
    mockPaint = null;
});

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('says of a line drawn twice that it stands for both steps', () => {
        open();
        openLine('Copper kettle');
        expect(said()).toContain(words().results.standsForStep.replace('{step}', money('10,000.00 EUR', '10 000,00 EUR')));
        expect(byId('count-drawn-twice')).toBeNull();
        cleanup();
        open({ lines: [resultLine({ hits: 2, projected: '-1000' })] });
        expect(textOf(byId('count-drawn-twice'))).toBe(money('1 line was drawn twice, by the hits of two steps in a row. It is counted once, and in the figures it stands for both steps.', '1 ред е изтеглен два пъти, от точките на две поредни стъпки. Брои се веднъж, а в изчисленията се отнася и за двете стъпки.'));
        openLine('Copper kettle');
        expect(said()).toContain(words().results.standsForTwoSteps.replace('{step}', money('10,000.00 EUR', '10 000,00 EUR')));
        noKeys();
    });

    it('sets the projected misstatement, the upper limit and the tolerable one side by side, before and after decisions', () => {
        const before = resultsView().projection.before!;
        const after = { ...before, drawn: '200', total: '-450', tooHigh: '-650', errors: 2, limit: { ...before.limit!, amount: '30650', forErrors: '0' } };
        open({ projection: { ...resultsView().projection, after } });
        noKeys();
        const figures = textOf(byId('count-figures'));
        for (const fact of [money('-450.00 EUR', '-450,00 EUR'), money('30,650.00 EUR', '30 650,00 EUR'), money('30,000.00 EUR', '30 000,00 EUR')]) expect(figures).toContain(fact);
        expect(figures).toContain(money('books too high by 650.00 EUR and too low by 200.00 EUR', 'счетоводните данни са завишени с 650,00 EUR и занижени с 200,00 EUR'));
        expect(figures).toContain(money('Before your decisions: -950.00 EUR, books too high by 1,150.00 EUR and too low by 200.00 EUR', 'Преди вашите решения: -950,00 EUR, счетоводните данни са завишени с 1150,00 EUR и занижени с 200,00 EUR'));
        expect(figures).toContain(money('Before your decisions: 31,525.00 EUR', 'Преди вашите решения: 31 525,00 EUR'));
        press('count-parts-open');
        const table = textOf(byId('count-figures-table'));
        for (const fact of [money('-950.00 EUR', '-950,00 EUR'), money('-1,150.00 EUR', '-1150,00 EUR'), money('200.00 EUR', '200,00 EUR'), money('31,525.00 EUR', '31 525,00 EUR')]) expect(table).toContain(fact);
        expect(textOf(byId('count-verdict'))).toContain(money('the upper limit, 30,650.00 EUR, is above the tolerable misstatement, 30,000.00 EUR', 'горната граница, 30 650,00 EUR, е над допустимото неправилно отчитане, 30 000,00 EUR'));
        expect(textOf(byId('count-parts-table'))).toContain(money('875.00 EUR', '875,00 EUR'));
        noKeys();
    });

    it('has words for every way the sample can end, and for every reason nothing can be said', () => {
        const { projection } = resultsView();
        const figures = projection.before!;
        for (const verdict of ['ENOUGH', 'NOT_ENOUGH', 'PROJECTED_ABOVE', 'TOO_MANY_ERRORS'] as const) {
            const one = { ...figures, verdict, limit: verdict === 'TOO_MANY_ERRORS' ? null : figures.limit };
            open({ projection: { ...projection, before: one, after: one, lines: { ...projection.lines, notCounted: 1 }, notDrawnFrom: { units: 4, value: '1200' } } });
            noKeys();
            expect(byId('count-not-counted')).not.toBeNull();
            expect(said()).toContain(money('1,200.00 EUR', '1200,00 EUR'));
            cleanup();
        }
        for (const why of ['NO_LIST', 'LINES_TO_COUNT', 'COUNT_NEEDS_COMPARISON', 'VALUE_MISSING', 'NOTHING_OF_VALUE'] as const) {
            open({ projection: { why, lines: { all: 60, toCount: why === 'LINES_TO_COUNT' ? 12 : 0, notComparable: why === 'COUNT_NEEDS_COMPARISON' ? 2 : 0, notCounted: 0, checkedOtherwise: 0, saidOtherwise: 0 }, notDrawnFrom: null, before: null, after: null } });
            noKeys();
            expect(textOf(byId('count-no-projection'))).toContain(words().results.noProjection[why]);
            expect(byId('count-figures')).toBeNull();
            cleanup();
        }
        // At random there is an estimate, and neither a limit nor a sentence.
        const estimate = { ...figures, certain: '0', drawn: '-700', total: '-700', tooHigh: '-700', tooLow: '0', limit: null, verdict: null };
        open({ draw: { method: 'RANDOM', tolerable: null, certainty: null, interval: null, populationUnits: 62, populationValue: '70000', leftOut: [] }, projection: { ...projection, before: estimate, after: estimate } });
        press('count-parts-open');
        noKeys();
        expect(byId('count-verdict')).toBeNull();
        expect(byId('count-no-limit')).not.toBeNull();
        expect(textOf(byId('count-figures-table'))).not.toContain(words().results.figure.limit);
    });

    it('says how many lines are still to count and shows them, while the page asks to count first', () => {
        const toCount = resultLine({ id: 'l-9', code: 'A07', name: 'Kettle lid', state: 'TO_COUNT', counted: null, why: 'TO_COUNT', difference: null, differenceValue: null, error: null, errorValue: null, projected: null, parts: 0, round: 2, askedAgain: true, entries: [resultEntry({ counts: false }), resultEntry({ id: 'e-9', ordinal: 2, round: 2, kind: 'ASKED_AGAIN', counts: false, quantity: null })], canDecide: false });
        open({ projection: { why: 'LINES_TO_COUNT', lines: { all: 4, toCount: 1, notComparable: 0, notCounted: 0, checkedOtherwise: 0, saidOtherwise: 0 }, notDrawnFrom: null, before: null, after: null }, open: openLines({ toCount: 1, undecided: 2 }), lines: [...resultsView().lines, toCount] }, {});
        expect(textOf(byId('count-no-projection'))).toContain(money('Still to count: 1 of 4 lines.', 'Остават за броене: 1 от 4 реда.'));
        expect(primaries()).toEqual(['count-enter']);
        fireEvent.click(within(byId('count-no-projection')!).getByRole('button'));
        expect(codes()).toEqual(['A07']);
        expect(textOf(byId('count-results-table'))).toContain(words().results.askedAgain);
        noKeys();
        // What is open is said beside the conclusion, and stops nobody.
        expect(textOf(byId('count-conclusion-open'))).toContain(words().conclusion.allTheSame);
    });

    it('shows every line in every state, with its words', () => {
        const lines = [
            resultLine({ id: 's-1', code: 'A21', difference: '6.9', differenceValue: null, projected: '200', damaged: '7', decision: 'STANDS', decisions: [{ ordinal: 1, about: '6.9', explained: '6.9', code: 'OTHER', note: 'Known', by: { id: 'u-2', name: null }, at: '2026-01-02T09:00:00.000Z' }] }),
            resultLine({ id: 's-2', code: 'A22', decision: 'OUT_OF_DATE', decisions: [{ ordinal: 1, about: '-50', explained: '-10', code: 'GOODS_IN_TRANSIT', note: 'Invoice 17', by: { id: 'u-1', name: 'Ana' }, at: '2026-01-02T09:00:00.000Z' }] }),
            resultLine({ id: 's-3', code: 'A23', state: 'NOT_COUNTED', counted: '0', difference: '-990', differenceValue: '-9900', canDecide: false, entries: [resultEntry({ kind: 'NOT_COUNTED', quantity: null, remarkCode: 'NO_ACCESS' })] }),
            ...(['WITHDRAWN', 'NO_LIST', 'NOT_IN_LIST', 'NO_BOOK_QUANTITY', 'COUNT_NEEDS_COMPARISON'] as const).map((why, i) =>
                resultLine({ id: `n-${i}`, code: null, name: `Thing ${i}`, basis: 'FLOOR', inList: why === 'NO_LIST' ? 'NO_LIST' : 'NO', state: why === 'WITHDRAWN' ? 'WITHDRAWN' : 'COUNTED', why, difference: null, differenceValue: null, projected: null, bookQuantity: null, bookValue: null, canDecide: false, checkedOtherwise: true, saidOtherwise: true,
                    entries: [resultEntry({ kind: 'CHECKED_OTHERWISE', typedAs: '900+40.5', notClients: '1', damaged: '2', cameIn: '3', wentOut: '4', spot: 'Back shelf', remarkCode: 'LATER_SALE', note: 'Sold in January', fromPaper: true, dayCorrected: true })] }),
            ),
        ];
        open({ lines });
        // The largest first; what has no value comes after those that have.
        expect(codes()).toEqual(['A23', 'A22', 'A21']);
        for (const group of ['ALL', 'UNDECIDED', 'NOT_COUNTED', 'CHECKED_OTHERWISE', 'SAID_OTHERWISE', 'DAMAGED', 'NOT_COMPARED'] as const) {
            fireEvent.click(byId('count-result-group')!);
            const name = words().results.group[group].replace(' ({count})', '');
            fireEvent.click(screen.getAllByRole('option').find((option) => textOf(option).startsWith(name))!);
            noKeys();
        }
        for (const why of ['NOT_IN_LIST', 'NO_BOOK_QUANTITY', 'COUNT_NEEDS_COMPARISON'] as const) expect(said()).toContain(words().results.notCompared[why]);
        cleanup();
        for (const line of lines) {
            open({ lines: [line] });
            fireEvent.click(byId('count-result-group')!);
            fireEvent.click(screen.getAllByRole('option').find((option) => textOf(option).startsWith(words().results.group.ALL.replace(' ({count})', '')))!);
            openLine(line.name!);
            expect(byId('count-line')).not.toBeNull();
            noKeys();
            if (line.state === 'NOT_COUNTED') expect(byId('count-line-not-counted')!.querySelector('a')!.getAttribute('href')).toBe('/t/acme/audits/inventory/counts/c-1/enter?find=A23');
            expect(byId('count-decision-form') !== null).toBe(line.canDecide && line.decision !== 'STANDS');
            cleanup();
        }
    });

    it('decides the difference on the screen: with a reason, how much, and how one knows', async () => {
        open();
        openLine('Copper kettle');
        noKeys();
        press('count-decision-save');
        expect(said()).toContain(words().results.chooseOne);
        for (const code of DECISION_CODES_OFFERED) expect(textOf(byId('count-decision-form'))).toContain(words().results.decision[code]);
        press('count-decision-GOODS_IN_TRANSIT');
        press('count-decision-save');
        expect(said()).toContain(words().results.noteNeeded);
        type('count-decision-note', ' Invoice 17 ');
        // The answer is lost, and the same is sent again with the same key.
        reply = () => ({ status: 502, json: {} });
        press('count-decision-save');
        await waitFor(() => expect(byId('count-decision-error')).not.toBeNull());
        const stands = resultLine({ decision: 'STANDS', error: '0', decisions: [{ ordinal: 1, about: '-49.5', explained: '-49.5', code: 'GOODS_IN_TRANSIT', note: 'Invoice 17', by: { id: 'u-1', name: 'Ana' }, at: '2026-01-02T09:00:00.000Z' }] });
        reply = () => ({ status: 200, json: resultsView({ lines: [stands] }) });
        press('count-decision-save');
        await waitFor(() => expect(byId('count-line-decision')).not.toBeNull());
        const decided = sent.filter(({ url }) => url.endsWith('/decisions')).map(({ body }) => body as Record<string, unknown>);
        expect(decided[0]).toEqual({ lineId: 'l-1', about: '-49.5', after: 0, code: 'GOODS_IN_TRANSIT', explained: '49.5', note: 'Invoice 17', commandKey: expect.any(String) });
        expect(decided[1]).toEqual(decided[0]);
        expect(textOf(byId('count-line-decision'))).toContain('Invoice 17');
        expect(byId('count-decision-form')).toBeNull();
        // It can be decided anew, and an error explains nothing.
        press('count-decide-again');
        press('count-decision-ERROR');
        type('count-decision-note', 'Nobody knows');
        press('count-decision-save');
        await waitFor(() => expect(sent.filter(({ url }) => url.endsWith('/decisions'))).toHaveLength(3));
        expect(sent.at(-1)!.body).toMatchObject({ code: 'ERROR', explained: null });
    });

    it('explains a part, and stops when the difference changed under the person who writes', async () => {
        open();
        openLine('Copper kettle');
        press('count-decision-MOVED_DURING_COUNT');
        fireEvent.click(screen.getByRole('radio', { name: words().results.explainsPart }));
        type('count-decision-note', 'Taken to the shop');
        press('count-decision-save');
        expect(said()).toContain(words().refused.EXPLAINED_NEEDED);
        type('count-decision-explained', '10');
        mockNow[RESULTS] = resultsView({ lines: [resultLine({ difference: '-40', differenceValue: '-400', counted: '950' })] });
        reply = () => refuse('DIFFERENCE_CHANGED');
        press('count-decision-save');
        await waitFor(() => expect(byId('count-decision-changed')).not.toBeNull());
        expect(sent.at(-1)!.body).toMatchObject({ about: '-49.5', explained: '10' });
        noKeys();
        expect((byId('count-decision-save') as HTMLButtonElement).disabled).toBe(true);
        reply = () => ({ status: 200, json: resultsView() });
        fireEvent.click(within(byId('count-decision-changed')!).getByRole('button'));
        press('count-decision-save');
        await waitFor(() => expect(sent.at(-1)!.body).toMatchObject({ about: '-40', explained: '40', note: 'Taken to the shop' }));
    });

    it('asks for another count of a line, for everybody', async () => {
        open();
        openLine('Copper kettle');
        press('count-ask-again');
        noKeys();
        const window_ = screen.getAllByRole('dialog').at(-1)!;
        expect(textOf(window_)).toContain('Ana');
        fireEvent.click(within(window_).getByRole('button', { name: words().enter.askAgain }));
        await waitFor(() => expect(byId('count-line')).toBeNull());
        expect(sent).toEqual([{ url: `/api/t/acme${COUNT}/entries`, method: 'POST', body: { lineId: 'l-1', kind: 'ASKED_AGAIN', round: 1, knownParts: 1, countedOn: '2025-12-30', commandKey: expect.any(String) } }]);
        expect(mockRead).toHaveBeenCalledWith(RESULTS, 'again');
        expect(mockRead).toHaveBeenCalledWith(COUNT, 'again');
    });

    it('takes a conclusion on what was read, and says when something was recorded meanwhile', async () => {
        open();
        expect(primaries()).toEqual(['count-conclude']);
        press('count-conclude');
        expect(said()).toContain(words().refused.CONCLUSION_NEEDED);
        type('count-conclusion-text', ' The books are right ');
        mockNow[RESULTS] = resultsView({ standsOn: 'e'.repeat(64) });
        reply = () => refuse('RESULTS_CHANGED');
        press('count-conclude');
        await waitFor(() => expect(byId('count-conclusion-changed')).not.toBeNull());
        expect(textOf(byId('count-conclusion-error'))).toContain(words().refused.RESULTS_CHANGED);
        noKeys();
        const concluded = resultsView({ lastSignOff: 1, conclusions: [conclusionView({ text: 'The books are right' })] });
        reply = () => ({ status: 200, json: concluded });
        press('count-conclude');
        await waitFor(() => expect(byId('count-conclusion-last')).not.toBeNull());
        expect(sent.map(({ body }) => (body as Record<string, unknown>).standsOn)).toEqual(['f'.repeat(64), 'e'.repeat(64)]);
        expect(sent[0]!.body).toMatchObject({ after: 0 });
        expect(textOf(byId('count-conclusion-last'))).toContain(words().conclusion.notReviewed);
        // A firm of one person reads why it stays so.
        expect(textOf(byId('count-conclusion-last'))).toContain(words().conclusion.whoReviews);
        expect(byId('count-review')).toBeNull();
        expect(primaries()).toEqual([]);
        noKeys();
    });

    it('is reviewed by somebody else, once, in a window that says what it means', async () => {
        const conclusion = conclusionView({ ordinal: 3, by: { id: 'u-2', name: 'Boris' } });
        open({ conclusions: [conclusion, { ...conclusion, ordinal: 1, text: 'An older one', review: { by: { id: 'u-3', name: 'Vera' }, at: '2026-01-02T09:00:00.000Z' } }], can: { record: true, review: true, export: true } });
        expect(primaries()).toEqual(['count-review']);
        press('count-conclusions-earlier');
        expect(said()).toContain('An older one');
        press('count-review');
        noKeys();
        reply = () => ({ status: 200, json: resultsView({ conclusions: [{ ...conclusion, review: { by: { id: 'u-1', name: 'Ana' }, at: '2026-01-04T09:00:00.000Z' } }] }) });
        fireEvent.click(within(screen.getAllByRole('dialog').at(-1)!).getByRole('button', { name: words().conclusion.reviewConfirm }));
        await waitFor(() => expect(textOf(byId('count-conclusion-last'))).toContain(words().conclusion.reviewed));
        expect(sent).toMatchObject([{ url: `/api/t/acme${COUNT}/review`, body: { conclusion: 3 } }]);
        expect(byId('count-review')).toBeNull();
        cleanup();

        // Something was recorded after both.
        open({ conclusions: [{ ...conclusion, review: { by: { id: 'u-1', name: 'Ana' }, at: '2026-01-04T09:00:00.000Z' } }], conclusionOutOfDate: true });
        expect(textOf(byId('count-conclusion-last'))).toContain(words().conclusion.outOfDate);
        expect(textOf(byId('count-conclusion-last'))).toContain(words().conclusion.outOfDateReviewedText);
        expect(primaries()).toEqual([]);
        press('count-conclude-again');
        expect(primaries()).toEqual(['count-conclude']);
        noKeys();
    });

    it('attaches a new file, something already there, or a large file in pieces, and takes one off again', async () => {
        const attachment = { id: 'at-1', entryId: null, evidence: { id: 'ev-1', title: 'Signed sheet', file: { fileId: 'f-1', name: 'sheet.pdf' }, deleted: false }, by: { id: 'u-1', name: 'Ana' }, at: '2026-01-03T09:00:00.000Z', takenOff: null };
        open({ attachments: [attachment, { ...attachment, id: 'at-2', entryId: 'e-1', evidence: null }, { ...attachment, id: 'at-3', evidence: { ...attachment.evidence, title: 'Gone', deleted: true } }, { ...attachment, id: 'at-4', evidence: { ...attachment.evidence, title: 'Old letter', file: null }, takenOff: { by: { id: 'u-2', name: 'Boris' }, at: '2026-01-04T09:00:00.000Z' } }] });
        noKeys();
        const list = byId('count-evidence')!;
        expect([...list.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/api/t/acme/evidence/files/f-1/download']);
        for (const fact of [words().results.evidence.hidden, words().results.evidence.deleted, 'Copper kettle']) expect(textOf(list)).toContain(fact);
        // What was taken off stays, with who, and cannot be taken off again.
        expect(textOf(byId('count-evidence-off'))).toContain('Old letter');
        expect(textOf(byId('count-evidence-off'))).toContain('Boris');
        expect(byId('count-evidence-off')!.querySelector('button')).toBeNull();

        press('count-attach');
        noKeys();
        press('count-attach-save');
        expect(textOf(byId('count-attach-error'))).toBe(words().results.evidence.choose);
        const choose = (name: string) => fireEvent.change(byId('count-attach-file')!, { target: { files: [new File(['x'], name, { type: 'application/pdf' })] } });
        choose('photo.pdf');
        // The file is saved, and the answer to attaching it is lost: it is not sent twice.
        reply = (url) => (url.endsWith('/evidence/uploads') ? { status: 201, json: { id: 'ev-9' } } : { status: 502, json: {} });
        press('count-attach-save');
        await waitFor(() => expect(byId('count-attach-error')).not.toBeNull());
        reply = () => ({ status: 200, json: resultsView({ attachments: [attachment] }) });
        press('count-attach-save');
        await waitFor(() => expect(byId('count-attach-form')).toBeNull());
        expect(sent.map(({ url }) => url.replace('/api/t/acme', ''))).toEqual(['/evidence/uploads', `${COUNT}/evidence`, `${COUNT}/evidence`]);
        expect(sent.at(-1)!.body).toEqual({ evidenceId: 'ev-9', entryId: null });

        press('count-attach');
        choose('large.pdf');
        press('count-attach-save');
        await waitFor(() => expect(mockPieces).toHaveBeenCalledWith('/api/t/acme/uploads', expect.any(File), { purpose: 'INVENTORY_COUNT_EVIDENCE', targetId: 'c-1' }));
        mockRead.mockClear();
        act(() => mockSaved!({ purpose: 'INVENTORY_COUNT_EVIDENCE', targetId: 'c-1', recordId: 'ev-10', kind: 'CREATED' }));
        expect(mockRead).toHaveBeenCalledWith(RESULTS, 'again');

        fireEvent.click(within(byId('count-evidence')!).getByRole('button', { name: words().results.evidence.remove }));
        expect(byId('count-evidence')!.querySelector('a')).toBeNull();
        reply = () => ({ status: 200, json: {} });
        await act(async () => void (await (mockUndo.mock.calls[0]![0] as { action: () => Promise<void> }).action()));
        expect(sent.at(-1)).toMatchObject({ url: `/api/t/acme${COUNT}/evidence/at-1`, method: 'DELETE' });
    });

    it('says what the sample is about, what it is not, and what went without a decision', () => {
        const { projection } = resultsView();
        open({
            count: { ...resultsView().count, places: ['Main hall'] },
            draw: { ...resultsView().draw!, populationUnits: 62, populationValue: '70000', leftOut: [{ reason: 'VALUE_NOT_POSITIVE', units: 14, value: null }, { reason: 'QUANTITY_NOT_POSITIVE', units: 1, value: '-20' }] },
            projection: { ...projection, before: { ...projection.before!, total: '-0.003', tooHigh: '-0.003', tooLow: '0' }, after: { ...projection.after!, total: '-0.003', tooHigh: '-0.003', tooLow: '0' }, lines: { ...projection.lines, checkedOtherwise: 1, saidOtherwise: 2 } },
            byHand: { errors: 3, withoutValue: 1, tooHigh: '-88', tooLow: '0' },
            lines: [...resultsView().lines, resultLine({ id: 'l-8', code: 'A08', basis: 'PICKED', checkedOtherwise: true, saidOtherwise: true, difference: '0', differenceValue: '0' })],
        });
        noKeys();
        const scope = textOf(byId('count-scope'));
        for (const fact of [money('62 items worth 70,000.00 EUR', '62 артикула на стойност 70 000,00 EUR'), 'Main hall', words().draw.reason.VALUE_NOT_POSITIVE, words().draw.reason.QUANTITY_NOT_POSITIVE, '14', money('-20.00 EUR', '-20,00 EUR')]) expect(scope).toContain(fact);
        // Under half a cent is not nothing.
        expect(textOf(byId('count-figures'))).toContain(money('books too high by less than 0.01 EUR', 'счетоводните данни са завишени с по-малко от 0,01 EUR'));
        expect(textOf(byId('count-by-hand'))).toContain(money('books too high by 88.00 EUR', 'счетоводните данни са завишени с 88,00 EUR'));
        for (const [id, group] of [['count-checked-otherwise', 'CHECKED_OTHERWISE'], ['count-said-otherwise', 'SAID_OTHERWISE']] as const) {
            expect(textOf(byId('count-conclusion-open'))).toContain(textOf(byId(id)!.firstChild as Element).trim());
            fireEvent.click(within(byId(id)!).getByRole('button'));
            expect(textOf(byId('count-result-group'))).toContain(words().results.group[group].replace(' ({count})', ''));
            expect(codes()).toEqual(['A08']);
        }
    });

    it('says when the decisions are what makes the sample enough', () => {
        const { projection, draw } = resultsView();
        const after = { ...projection.before!, total: '0', tooHigh: '0', tooLow: '0', errors: 0, limit: { ...projection.before!.limit!, amount: '30000' }, verdict: 'ENOUGH' as const };
        open({ projection: { ...projection, after }, draw });
        noKeys();
        expect(textOf(byId('count-verdict'))).toContain(words().results.verdictAfter);
        expect(textOf(byId('count-verdict-before'))).toContain(money('31,525.00 EUR', '31 525,00 EUR'));
        expect(textOf(byId('count-figures'))).toContain(words().results.books.NONE);
        // Not in the colour of good news.
        const { className } = byId('count-verdict')!;
        cleanup();
        open({ projection: { ...projection, before: after, after } });
        expect(byId('count-verdict')!.className).not.toBe(className);
        expect(byId('count-verdict-before')).toBeNull();
    });

    it('never says there is no difference while lines were not compared', () => {
        const same = resultsView().lines[2]!;
        const late = resultLine({ id: 'l-7', code: 'A07', why: 'COUNT_NEEDS_COMPARISON', difference: null, differenceValue: null, error: null, errorValue: null, projected: null, canDecide: false });
        open({ lines: [same, late], projection: { why: 'COUNT_NEEDS_COMPARISON', lines: { all: 2, toCount: 0, notComparable: 1, notCounted: 0, checkedOtherwise: 0, saidOtherwise: 0 }, notDrawnFrom: null, before: null, after: null } });
        // What was not compared comes first, by itself.
        expect(codes()).toEqual(['A07']);
        const choose = (group: 'DIFFERENCE') => {
            fireEvent.click(byId('count-result-group')!);
            fireEvent.click(screen.getAllByRole('option').find((option) => textOf(option).startsWith(words().results.group[group].replace(' ({count})', '')))!);
        };
        choose('DIFFERENCE');
        expect(textOf(byId('count-none-to-show'))).toContain(money('No difference in the lines that could be compared: 1 of 2.', 'Няма разлика в редовете, които можаха да се сравнят: 1 от 2.'));
        fireEvent.click(within(byId('count-none-to-show')!).getByRole('button'));
        expect(codes()).toEqual(['A07']);
        noKeys();
        // And the way to where a wrong day is corrected.
        fireEvent.click(within(byId('count-what-to-compare')!).getByRole('button'));
        expect(window.location.search).toContain('tab=places');
        cleanup();
        window.history.replaceState(null, '', '/t/acme/audits/inventory/counts/c-1?tab=results');
        open({ lines: [same] });
        expect(textOf(byId('count-none-to-show'))).toBe(words().results.allTheSame);
    });

    it('shows what the other draws from the list found', () => {
        const figures = { ...resultsView().projection.before!, errors: 7 };
        open({ otherDraws: [{ id: 'c-0', number: 1, label: 'First try', setAside: { code: 'WRONG_SETTINGS', note: 'The wrong hall' }, lines: { all: 60, answered: 60, errors: 7 }, currency: 'EUR', certainty: 95, tolerable: '30000', figures }] });
        noKeys();
        const others = byId('count-other-draws')!;
        for (const fact of ['First try', 'The wrong hall', money('Lines with an error: 7.', 'Редове с грешка: 7.'), money('31,525.00 EUR', '31 525,00 EUR')]) expect(textOf(others)).toContain(fact);
        expect(others.querySelector('a')!.getAttribute('href')).toBe('/t/acme/audits/inventory/counts/c-0?tab=results');
    });

    it('keeps the words of a decision when a colleague asks again or decides, and saves nothing over theirs', async () => {
        open();
        openLine('Copper kettle');
        press('count-decision-OTHER');
        type('count-decision-note', 'Twelve lines of reasons');
        const toCount = resultLine({ state: 'TO_COUNT', counted: null, why: 'TO_COUNT', difference: null, differenceValue: null, error: null, errorValue: null, projected: null, canDecide: false });
        mockNow[RESULTS] = resultsView({ lines: [toCount] });
        reply = () => refuse('COUNT_LINE_NOT_COUNTED');
        press('count-decision-save');
        await waitFor(() => expect(textOf(byId('count-decision-changed'))).toContain(words().results.nothingToDecide.TO_COUNT));
        expect((byId('count-decision-note') as HTMLTextAreaElement).value).toBe('Twelve lines of reasons');
        expect((byId('count-decision-save') as HTMLButtonElement).disabled).toBe(true);
        noKeys();

        const theirs = { ordinal: 1, about: '-49.5', explained: '-49.5', code: 'GOODS_IN_TRANSIT' as const, note: 'Invoice 17', by: { id: 'u-2', name: 'Boris' }, at: '2026-01-02T09:00:00.000Z' };
        mockAnswers[RESULTS] = resultsView({ lines: [resultLine({ decision: 'STANDS', error: '0', decisions: [theirs] })] });
        act(() => mockPaint!());
        expect(textOf(byId('count-decision-changed'))).toContain('Boris');
        expect(textOf(byId('count-decision-changed'))).toContain(words().results.decision.GOODS_IN_TRANSIT);
        expect((byId('count-decision-save') as HTMLButtonElement).disabled).toBe(true);
        noKeys();
        fireEvent.click(within(byId('count-decision-changed')!).getByRole('button'));
        reply = () => ({ status: 200, json: resultsView() });
        press('count-decision-save');
        await waitFor(() => expect(sent.at(-1)!.body).toMatchObject({ after: 1, code: 'OTHER', note: 'Twelve lines of reasons' }));
    });

    it('keeps the words of a conclusion on another tab, and when somebody else concluded or the audit was completed', () => {
        open();
        type('count-conclusion-text', 'Half an hour of work');
        for (const tab of ['draw', 'results']) fireEvent.click(document.querySelector(`[role="tab"][id*="${tab}"], [data-tab="${tab}"]`) ?? screen.getAllByRole('tab').find((one) => textOf(one).startsWith((words().tab as Record<string, string>)[tab]!.split(' {')[0]!))!);
        expect((byId('count-conclusion-text') as HTMLTextAreaElement).value).toBe('Half an hour of work');

        mockAnswers[RESULTS] = resultsView({ lastSignOff: 1, standsOn: 'e'.repeat(64), conclusions: [conclusionView({ by: { id: 'u-2', name: 'Boris' } })] });
        act(() => mockPaint!());
        expect(textOf(byId('count-conclusion-changed'))).toContain('Boris');
        expect((byId('count-conclusion-text') as HTMLTextAreaElement).value).toBe('Half an hour of work');

        mockAnswers[RESULTS] = resultsView({ closed: true, can: { record: false, review: false, export: true } });
        act(() => mockPaint!());
        expect(textOf(byId('count-conclusion-ended'))).toContain(words().conclusion.cannotSave);
        expect((byId('count-conclusion-text') as HTMLTextAreaElement).value).toBe('Half an hour of work');
        expect((byId('count-conclude') as HTMLButtonElement).disabled).toBe(true);
        noKeys();
    });

    it('says what was recorded after a conclusion, what it was given on, and what is open, also to the reviewer', () => {
        const conclusion = conclusionView({ ordinal: 1, by: { id: 'u-2', name: 'Boris' }, rulesChanged: true });
        const one = { lineId: 'l-1', name: 'Copper kettle' };
        open({ conclusions: [conclusion], conclusionOutOfDate: true, lastSignOff: 1, since: { lines: [], numbers: [one, one], decisions: [], places: ['', 'Main hall'] }, evidenceSince: { attached: 1, takenOff: 1 } });
        noKeys();
        const last = textOf(byId('count-conclusion-last'));
        for (const fact of [money('numbers: 2', 'числа: 2'), 'Main hall', words().noPlace, money('Evidence taken off after this conclusion: 1.', 'Доказателства, премахнати след това заключение: 1.')]) expect(last).toContain(fact);
        fireEvent.click(within(byId('count-conclusion-since')!).getByRole('button', { name: 'Copper kettle' }));
        expect(byId('count-line')).not.toBeNull();
        cleanup();

        open({ conclusions: [conclusion], lastSignOff: 1, can: { record: true, review: true, export: true }, open: openLines({ undecided: 1, notInList: 2 }) });
        const open_ = textOf(byId('count-conclusion-open'));
        for (const fact of [money('Differences not decided: 1.', '1'), money('the list does not have them there: 2.', ': 2.'), money('31,525.00 EUR', '31 525,00 EUR')]) expect(open_).toContain(fact);
        press('count-review');
        expect(textOf(byId('count-review-text'))).toContain(money('31,525.00 EUR', '31 525,00 EUR'));
        noKeys();
        fireEvent.click(within(byId('count-conclusion-last')!).getByText(words().conclusion.givenOn));
        for (const fact of [money('-950.00 EUR', '-950,00 EUR'), words().conclusion.rulesChanged]) expect(textOf(byId('count-conclusion-last'))).toContain(fact);
        cleanup();
        // Of a completed audit it asks nobody for anything.
        open({ closed: true, can: { record: false, review: false, export: true }, conclusions: [conclusion], conclusionOutOfDate: true });
        expect(textOf(byId('count-conclusion-last'))).toContain(words().conclusion.outOfDateClosed);
    });

    it('is read and exported when the audit is completed, and changes nothing', async () => {
        const closed = { closed: true, can: { record: false, review: false, export: true } };
        open({ ...closed, conclusions: [], lines: resultsView().lines.map((line) => ({ ...line, canDecide: false })) }, { ...DONE, closed: true, audit: { id: 'a-1', title: 'FY2025', status: 'COMPLETED' }, can: { count: false, setAside: false, print: true } });
        noKeys();
        expect(primaries()).toEqual([]);
        expect(textOf(byId('count-conclusion'))).toContain(words().conclusion.noneYet);
        for (const id of ['count-conclusion-form', 'count-attach', 'count-review']) expect(byId(id)).toBeNull();
        openLine('Copper kettle');
        for (const id of ['count-decision-form', 'count-ask-again', 'count-attach-1']) expect(byId(id)).toBeNull();
        press('count-export');
        await waitFor(() => expect(mockSaveBlob).toHaveBeenCalledWith(expect.any(Blob), 'count.xlsx'));
        reply = () => refuse('SOMETHING_NEW');
        press('count-export');
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(words().refused.OTHER));
        cleanup();
        // A count with no lines and no list has words too.
        open({ lines: [], draw: null, open: openLines(), projection: { why: 'NO_LIST', lines: { all: 0, toCount: 0, notComparable: 0, notCounted: 0, checkedOtherwise: 0, saidOtherwise: 0 }, notDrawnFrom: null, before: null, after: null } }, { method: 'NO_LIST', list: null, draw: null, draws: [], lines: [], progress: { all: 0, toCount: 0, counted: 0, notCounted: 0, withdrawn: 0 } });
        noKeys();
        expect(primaries()).toEqual(['count-enter']);
    });
});

it('does not lose a decision that is being written', () => {
    open();
    openLine('Copper kettle');
    press('count-decision-ERROR');
    fireEvent.click(screen.getByRole('button', { name: en.common.close }));
    const asked = screen.getAllByRole('dialog').at(-1)!;
    expect(textOf(asked)).toContain(words().results.leaveTitle);
    fireEvent.click(within(asked).getByRole('button', { name: words().results.leaveCancel }));
    expect(byId('count-decision-form')).not.toBeNull();
});
