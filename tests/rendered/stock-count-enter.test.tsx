/**
 * Counting in the store (Infleqt Audit 7b): the cards of `/enter`, in both languages.
 *
 *   - nothing of the book is on the page, nor what another person counted;
 *   - the entry is on the page and in no window;
 *   - a number is on the device before it goes, and the next field is next;
 *   - a line that somebody else counted while this person typed is asked about, and
 *     never saved as one more part unasked;
 *   - a number that was not accepted is first, with why and what can be done;
 *   - a barcode is one whole code; what is on no card can be added.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory/counts/c-1/enter',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
const mockUrl = (path: string) => `/api/t/acme${path}`;
const mockTenant = { tenantId: 't-1', userId: 'user-ann', tenantSlug: 'acme' };
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => mockUrl,
    useTenantContext: () => mockTenant,
}));
/** A store of one answer that `mutate` writes into, as the real cache does. */
let mockSheet: unknown;
const mockListeners = new Set<() => void>();
const mockMutate = jest.fn((next?: (now: unknown) => unknown) => {
    if (typeof next === 'function') mockSheet = next(mockSheet);
    mockListeners.forEach((tell) => tell());
});
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => {
        const data = jest.requireActual<typeof React>('react').useSyncExternalStore(
            (tell: () => void) => (mockListeners.add(tell), () => mockListeners.delete(tell)),
            () => mockSheet,
        );
        return { data, error: undefined, mutate: mockMutate };
    },
}));

import { CountEnterClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/enter/CountEnterClient';
import { dropUnsent, unsentOf } from '@/lib/hooks/unsent-work';
import { ownEntry, sheetLine, sheetView } from '../helpers/stock-count';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const words = () => (mockLocale === 'en' ? en : bg).auditInventoryCount;
const byId = (id: string) => document.getElementById(id);
const field = (line: string) => byId(`count-quantity-${line}`) as HTMLInputElement;
const card = (line: string) => within(byId(`count-line-${line}`)!);
const type = (id: string, value: string) => fireEvent.change(byId(id)!, { target: { value } });
const save = (line: string) => fireEvent.click(byId(`count-save-${line}`)!);
const cards = () => screen.queryAllByTestId('count-line').map(({ id }) => id.replace('count-line-', ''));
const noKeys = () => expect(document.body.innerHTML).not.toMatch(/audit(?:Inventory|Datasets)(?:Count)?\./);
const primaries = () => [...document.querySelectorAll('a, button')].filter(({ className }) => String(className).split(' ').includes('bg-[var(--brand-emphasis)]')).map(({ id, textContent }) => id || textContent);

type Reply = { status: number; json: unknown } | 'NO_SIGNAL';
let sent: { url: string; body: Record<string, unknown> }[];
let reply: (body: Record<string, unknown>, url: string) => Reply;
const saved = (body: Record<string, unknown>): Reply => {
    const line = sheetView().lines.find(({ id }) => id === body.lineId) ?? sheetLine({ id: String(body.lineId) });
    return { status: 200, json: { entryId: 'e-9', line: { ...line, state: 'COUNTED', parts: 1, mine: [ownEntry({ quantity: '12' })] } } };
};
const refused = (details: object): Reply => ({ status: 409, json: { error: { message: 'an English sentence', details } } });

beforeEach(() => {
    window.localStorage.clear();
    dropUnsent(...unsentOf(mockTenant.userId));
    window.history.replaceState(null, '', '/t/acme/audits/inventory/counts/c-1/enter?day=2025-12-31');
    mockLocale = 'en';
    mockMutate.mockClear();
    mockSheet = sheetView();
    sent = [];
    reply = saved;
    Element.prototype.scrollIntoView = jest.fn();
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        sent.push({ url: String(url), body });
        const answer = reply(body, String(url));
        if (answer === 'NO_SIGNAL') throw new TypeError('Failed to fetch');
        return { ok: answer.status < 300, status: answer.status, json: async () => answer.json, text: async () => JSON.stringify(answer.json), headers: new Headers({ 'content-type': 'application/json' }) };
    }) as never;
});
afterEach(cleanup);
const show = (props: Partial<React.ComponentProps<typeof CountEnterClient>> = {}) => render(<CountEnterClient tenantSlug="acme" countId="c-1" fromPaper={false} {...props} />);
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('has words in each state of the page and of a line', () => {
        const by = { id: 'u-2', name: null };
        const lines = [
            sheetLine({ askedAgain: true, round: 2, canWithdraw: true, others: [{ by, at: '2025-12-30T09:00:00.000Z' }] }),
            sheetLine({ id: 'l-4', state: 'COUNTED', parts: 1, unit: null, mine: [ownEntry({ typedAs: '3*12+4', fromPaper: true, note: 'dusty', spot: 'back shelf', notClients: '2', damaged: '1', cameIn: '3', wentOut: '4', remarkCode: 'OTHER' })] }),
            sheetLine({ id: 'l-5', state: 'NOT_COUNTED', name: null, mine: [ownEntry({ kind: 'NOT_COUNTED', quantity: null, remarkCode: 'NO_ACCESS' })] }),
            sheetLine({ id: 'l-6', state: 'WITHDRAWN', code: null, place: '', canWithdraw: true }),
        ];
        const states: [Partial<ReturnType<typeof sheetView>>, boolean][] = [
            [{ lines }, false],
            [{ lines }, true],
            [{ lines: [], places: [] }, false],
            [{ lines, can: { count: false, print: true } }, false],
            [{ lines, closed: true, can: { count: false, print: true } }, false],
            [{ lines, can: { count: false, print: true }, count: { ...sheetView().count, setAside: { code: 'WRONG_LIST', at: '2025-12-31T09:00:00.000Z' } } }, false],
        ];
        for (const [over, fromPaper] of states) {
            mockSheet = sheetView(over);
            show({ fromPaper });
            for (const button of ['TO_COUNT', 'DONE', 'ALL']) {
                fireEvent.click(document.querySelector(`[role="radio"][data-value="${button}"]`) ?? [...document.querySelectorAll('[role="radio"]')].at(['TO_COUNT', 'DONE', 'ALL'].indexOf(button) - 3)!);
                noKeys();
                expect(primaries()).toEqual([]);
            }
            if (over.can) expect(document.querySelectorAll('input[inputmode="decimal"]')).toHaveLength(0);
            cleanup();
        }
    });

    it('saves a number on the device first, sends it once, and goes to the next', async () => {
        reply = () => 'NO_SIGNAL';
        show();
        type('count-quantity-l-1', locale === 'en' ? '3*12+4.5' : '3*12+4,5');
        expect(primaries()).toEqual(['count-save-l-1']);
        expect(card('l-1').getByText(new RegExp(locale === 'en' ? '40\\.5' : '40,5'))).toBeTruthy();
        save('l-1');
        await settle();
        // The line stays where it was, and says that it waits; the next is ready to be typed into.
        expect(cards()).toEqual(['l-1', 'l-2', 'l-3']);
        expect(card('l-1').getAllByText(words().enter.waiting).length).toBeGreaterThan(0);
        expect(document.activeElement).toBe(field('l-2'));
        expect(byId('count-waiting')!.textContent).toContain(words().waiting.offlineText);
        const stored = JSON.stringify(window.localStorage);
        for (const name of ['Copper', 'K-100', 'Main hall', 'Yard', 'pcs']) expect(stored).not.toContain(name);
        noKeys();

        reply = saved;
        fireEvent.click(byId('count-waiting-send')!);
        await waitFor(() => expect(byId('count-waiting')).toBeNull());
        expect(new Set(sent.map(({ body }) => body.commandKey)).size).toBe(1);
        expect(sent.at(-1)).toMatchObject({ url: '/api/t/acme/audits/inventory/counts/c-1/entries', body: { lineId: 'l-1', kind: 'COUNTED', typed: locale === 'en' ? '3*12+4.5' : '3*12+4,5', countedOn: '2025-12-31', fromPaper: false, round: 1, knownParts: 0, typedByUserId: 'user-ann' } });
        expect(card('l-1').getByText(words().lineState.COUNTED)).toBeTruthy();
    });

    it('asks about a line somebody else counted while this person typed', async () => {
        reply = (body) => (body.again ? saved(body) : refused({ reason: 'COUNT_LINE_HAS_ANOTHER_PART', round: 1, parts: [{ by: { id: 'u-2', name: 'Boris' }, at: '2025-12-31T09:00:00.000Z' }] }));
        show();
        type('count-quantity-l-1', '12');
        // The sheet is read again meanwhile, and Boris is on it.
        act(() => void mockMutate((now) => ({ ...(now as object), lines: [sheetLine({ state: 'COUNTED', parts: 1, others: [{ by: { id: 'u-2', name: 'Boris' }, at: '2025-12-31T09:00:00.000Z' }] }), ...sheetView().lines.slice(1)] })));
        expect(field('l-1').value).toBe('12');
        save('l-1');
        await waitFor(() => expect(card('l-1').getByText(words().refused.COUNT_LINE_HAS_ANOTHER_PART)).toBeTruthy());
        expect(sent[0]!.body).toMatchObject({ knownParts: 0, again: false });
        noKeys();
        fireEvent.click(card('l-1').getByText(words().enter.sameGoods));
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1]!.body).toMatchObject({ knownParts: 1, again: true, commandKey: sent[0]!.body.commandKey });
    });

    it('shows what was not accepted first, with why, and discards it only when asked twice', async () => {
        reply = () => refused({ reason: 'COUNT_DAY_IN_FUTURE' });
        show();
        type('count-quantity-l-3', '7');
        save('l-3');
        await waitFor(() => expect(card('l-3').getByText(words().refused.COUNT_DAY_IN_FUTURE)).toBeTruthy());
        expect(cards()[0]).toBe('l-3');
        // It is answered before another number of the line is typed.
        expect(field('l-3')).toBeNull();
        noKeys();
        fireEvent.click(card('l-3').getByText(words().enter.discard));
        const ask = await screen.findByText(words().enter.discardConfirm);
        expect(window.localStorage.length).toBe(1);
        noKeys();
        fireEvent.click(ask);
        await waitFor(() => expect(window.localStorage.length).toBe(0));
        expect(field('l-3').value).toBe('');
    });

    it('finds a barcode as one whole code, and offers what is on no card to be added', async () => {
        reply = (body) => (body.basis === 'FLOOR' ? { status: 200, json: { line: sheetLine({ id: 'l-8', code: 'Z-9', name: 'Lamp', state: 'COUNTED', parts: 1, canWithdraw: true, mine: [ownEntry()] }) } } : saved(body));
        show();
        type('count-search', 'p-20');
        expect(cards()).toEqual(['l-3']);
        fireEvent.keyDown(byId('count-search')!, { key: 'Enter' });
        expect(document.activeElement).toBe(field('l-3'));
        type('count-search', 'pan');
        expect(cards()).toEqual(['l-2', 'l-3']);
        type('count-search', 'Z-9');
        expect(cards()).toEqual([]);
        expect(screen.getByText(words().enter.notFound)).toBeTruthy();
        fireEvent.click(byId('count-add-found')!);
        expect((byId('count-found-code') as HTMLInputElement).value).toBe('Z-9');
        noKeys();
        fireEvent.click(byId('count-found-save')!);
        expect(sent).toEqual([]);
        type('count-found-name', 'Lamp');
        type('count-found-quantity', '4');
        fireEvent.click(byId('count-found-save')!);
        await waitFor(() => expect(byId('count-found')).toBeNull());
        expect(sent[0]).toMatchObject({ url: '/api/t/acme/audits/inventory/counts/c-1/lines', body: { basis: 'FLOOR', code: 'Z-9', name: 'Lamp', unit: null, place: '', counted: { typed: '4', countedOn: '2025-12-31', fromPaper: false } } });
        expect(cards()).toContain('l-8');
    });
});

it('keeps what was found on the page when it could not be saved, and shows a line that is there already', async () => {
    reply = () => 'NO_SIGNAL';
    show();
    fireEvent.click(byId('count-add-found')!);
    type('count-found-code', 'P-200');
    type('count-found-quantity', '4');
    fireEvent.click(byId('count-found-save')!);
    await waitFor(() => expect(byId('count-found-error')!.textContent).toBe(en.auditInventoryCount.found.notSaved));
    expect(window.localStorage.length).toBe(0);
    reply = () => refused({ reason: 'COUNT_LINE_ALREADY_THERE' });
    fireEvent.click(byId('count-found-save')!);
    await waitFor(() => expect(byId('count-found-error')!.textContent).toContain(en.auditInventoryCount.refused.COUNT_LINE_ALREADY_THERE));
    // The same goods again are the same request.
    expect(sent[1]!.body.commandKey).toBe(sent[0]!.body.commandKey);
    fireEvent.click(screen.getByText(en.auditInventoryCount.found.show));
    expect(cards()).toEqual(['l-2']);
});

it('types a signed sheet with one day for all of it, and no time that nobody knows', async () => {
    window.history.replaceState(null, '', '/t/acme/audits/inventory/counts/c-1/enter?from=paper');
    show({ fromPaper: true });
    // The day of the count is proposed, and no warning says that it is not today: it is what the sheet says.
    expect(byId('count-not-today')).toBeNull();
    type('count-quantity-l-1', '5');
    save('l-1');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toMatchObject({ fromPaper: true, countedAt: null, countedOn: '2025-12-30' });
});

it('asks whether the day is right when it is not today, and keeps the answer in the address', () => {
    show();
    expect(byId('count-day-line')!.textContent).toContain('31 Dec 2025');
    fireEvent.click(byId('count-use-today')!);
    expect(byId('count-not-today')).toBeNull();
    const now = new Date();
    expect(new URLSearchParams(window.location.search).get('day')).toBe(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`);
});

it('corrects a saved number by a new one that names it, and needs a reason', async () => {
    mockSheet = sheetView({ lines: [sheetLine({ state: 'COUNTED', parts: 1, mine: [ownEntry()] })] });
    show();
    fireEvent.click(screen.getAllByRole('radio').at(-1)!);
    fireEvent.click(card('l-1').getByText(en.auditInventoryCount.enter.correct));
    type('count-quantity-l-1', '41');
    save('l-1');
    expect(card('l-1').getByText(en.auditInventoryCount.refused.REMARK_NEEDED)).toBeTruthy();
    expect(sent).toEqual([]);
    fireEvent.click(byId('count-remark-l-1-TYPING_MISTAKE')!);
    save('l-1');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toMatchObject({ typed: '41', replacesEntryId: 'e-1', remarkCode: 'TYPING_MISTAKE', knownParts: 1 });
});

it('takes a waiting number back into the field, with what this person knew when it was typed', async () => {
    reply = () => 'NO_SIGNAL';
    show();
    type('count-quantity-l-1', '12');
    save('l-1');
    await settle();
    fireEvent.click(card('l-1').getByText(en.auditInventoryCount.enter.change));
    expect(field('l-1').value).toBe('12');
    expect(window.localStorage.length).toBe(0);
    type('count-quantity-l-1', '13');
    sent = [];
    save('l-1');
    await settle();
    expect(sent[0]!.body).toMatchObject({ typed: '13', knownParts: 0, round: 1 });
});

it('puts a sign where the caret is, without taking the focus from the field', () => {
    show();
    type('count-quantity-l-1', '312');
    field('l-1').focus();
    field('l-1').setSelectionRange(1, 1);
    const times = card('l-1').getByLabelText(en.auditInventoryCount.enter.times);
    expect(fireEvent.mouseDown(times)).toBe(false);
    fireEvent.click(times);
    expect(field('l-1').value).toBe('3*12');
});
