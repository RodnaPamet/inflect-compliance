/**
 * How a bank match is built on screen before it is sent (Inflect Business
 * P20.3): every amount in whole minor units, each line in its own direction,
 * nothing proposed until the difference is zero, and the first thing missing
 * named. The server checks the match again; these hold what a person is told
 * before they press.
 */
import {
    bankAccountName, bankAmountText, bankMatchesPath, bankMatchFilterOf, bankMovementsPath, bankSuggestionsPath, bankWorkStateOf, EMPTY_HAND_FORM, handCashMinor, handEntryDay,
    handFormFromSuggestion, handMatchBody, handPaidMinor, handTotals, isZeroAmount, leftOpenAfter, needsRate, negatedText, startingItemAmount, startingLine, suggestionBody,
    unsignedText, type BankSuggestionWire, type HandForm, type HandMatchContext, type HandOpenItem, type HandOtherLine,
} from '@/lib/erp/bank-match-ui';

const invoice = (over: Partial<HandOpenItem> = {}): HandOpenItem => ({
    id: 'i-1', counterparty: 'CUSTOMER', counterpartyId: 'c-1', documentRef: '1001', entryDay: '2026-03-02', dueDay: null, currency: 'EUR', open: '480.00', ...over,
});
const bill = invoice({ id: 'b-1', counterparty: 'SUPPLIER', counterpartyId: 's-1', entryDay: '2026-03-09', open: '-120.00' });
const ctxOf = (remaining: string, over: Partial<HandMatchContext['movement']> = {}): HandMatchContext => ({
    movement: { id: 'm-1', currency: 'EUR', remaining, ...over },
    bookCurrency: 'EUR',
    items: new Map([['i-1', invoice()], ['b-1', bill]]),
});
const form = (over: Partial<HandForm> = {}): HandForm => ({ ...EMPTY_HAND_FORM, ...over });
const other = (over: Partial<HandOtherLine> = {}): HandOtherLine => ({ kind: 'FEE', accountCode: '629', party: '', direction: 'OUT', amount: '1.50', ...over });
const suggestion = (over: Partial<BankSuggestionWire>): BankSuggestionWire =>
    ({ kind: 'ITEMS', certainty: 'STRONG', items: [], onAccount: null, transferMovementId: null, returnsMatchId: null, ...over }) as BankSuggestionWire;
const item = (counterpartyKind: 'CUSTOMER' | 'SUPPLIER', amount: string) => ({ openItemId: 'i-1', amount, counterpartyKind }) as unknown as BankSuggestionWire['items'][number];

describe('what the lists ask for', () => {
    it('falls back to the work that waits when the address names no known filter', () => {
        expect([bankWorkStateOf('ALL'), bankWorkStateOf('x'), bankWorkStateOf(undefined)]).toEqual(['ALL', 'OPEN', 'OPEN']);
        expect([bankMatchFilterOf('RETURNED'), bankMatchFilterOf('ALL'), bankMatchFilterOf('x')]).toEqual(['RETURNED', 'ALL', 'PROPOSED']);
    });

    it('names only the filters in force', () => {
        const query = (path: string) => Object.fromEntries(new URLSearchParams(path.split('?')[1]));
        expect(query(bankMovementsPath('bk', {}))).toEqual({ state: 'OPEN', limit: expect.any(String) });
        expect(query(bankMovementsPath('bk', { bankAccountId: 'a-1', state: 'ALL' }, 'cur'))).toEqual({ bankAccountId: 'a-1', state: 'ALL', limit: expect.any(String), cursor: 'cur' });
        expect(query(bankMatchesPath('bk', {}))).toMatchObject({ status: 'PROPOSED' });
        expect(query(bankMatchesPath('bk', { status: 'ALL' }))).not.toHaveProperty('status');
        expect(bankSuggestionsPath('m-1')).toBe('/erp/bank-movements/m-1/suggestions');
    });
});

describe('an amount on screen', () => {
    it('shows what the server returned when it cannot be formatted', () => {
        expect(bankAmountText('12.30', 'EUR', 'en-GB')).toBe('€12.30');
        expect(bankAmountText('n/a', 'EUR', 'en-GB')).toBe('n/a EUR');
        expect(bankAmountText('12.30', 'not a currency', 'en-GB')).toBe('12.30 not a currency');
    });

    it('turns a sign round, and leaves zero alone', () => {
        expect([unsignedText('-5.00'), unsignedText('5.00')]).toEqual(['5.00', '5.00']);
        expect([negatedText('-5.00'), negatedText('5.00'), negatedText('0.00')]).toEqual(['5.00', '-5.00', '0.00']);
        expect([isZeroAmount('0.00'), isZeroAmount('0.01'), isZeroAmount(null)]).toEqual([true, false, false]);
        expect(bankAccountName({ label: 'Main', identifierTail: '1234' })).toBe('Main •••• 1234');
    });
});

describe('a suggestion sent as it stands', () => {
    const euros = { id: 'm-1', currency: 'EUR' };
    const dollars = { id: 'm-1', currency: 'USD' };
    const oneEach = [{ code: '411', controlKind: 'RECEIVABLE' }, { code: '401', controlKind: 'PAYABLE' }];

    it('is offered only when nothing is left for a person to complete', () => {
        const paid = suggestion({ items: [item('CUSTOMER', '480.00')] });
        expect(suggestionBody(paid, euros, 'EUR', oneEach)).toEqual({ movements: [{ movementId: 'm-1' }], targets: [{ kind: 'OPEN_ITEM', openItemId: 'i-1', amount: '480.00' }] });
        expect(suggestionBody(paid, euros, null, oneEach)).toBeNull();
        expect(suggestionBody(paid, dollars, 'EUR', oneEach)).toBeNull();
    });

    it('writes a transfer at one rate for both of its transactions', () => {
        const transfer = suggestion({ kind: 'TRANSFER', transferMovementId: 'm-2' });
        expect(suggestionBody(transfer, euros, 'EUR', [])).toEqual({ movements: [{ movementId: 'm-1' }, { movementId: 'm-2' }], targets: [] });
        expect(suggestionBody(transfer, dollars, 'EUR', [])).toBeNull();
        expect(suggestionBody(transfer, dollars, 'EUR', [], ' 0.92 ')).toEqual({ movements: [{ movementId: 'm-1', rate: '0.92' }, { movementId: 'm-2', rate: '0.92' }], targets: [] });
        expect(suggestionBody(suggestion({ kind: 'TRANSFER' }), euros, 'EUR', [])).toBeNull();
    });

    it('names the match a returned payment undoes', () => {
        expect(suggestionBody(suggestion({ kind: 'RETURN', returnsMatchId: 'x-1' }), euros, 'EUR', [])).toEqual({
            movements: [{ movementId: 'm-1' }], targets: [{ kind: 'RETURN', returnsMatchId: 'x-1' }],
        });
        expect(suggestionBody(suggestion({ kind: 'RETURN' }), euros, 'EUR', [])).toBeNull();
    });

    it('keeps money on account in the party\'s only account, and asks when there are two', () => {
        const over = (kind: 'CUSTOMER' | 'SUPPLIER', amount: string) => suggestion({ items: [item(kind, amount)], onAccount: { counterpartyId: 'p-1', amount } as BankSuggestionWire['onAccount'] });
        expect(suggestionBody(over('CUSTOMER', '20.00'), euros, 'EUR', oneEach)?.targets[1]).toEqual({ kind: 'ON_ACCOUNT', amount: '20.00', accountCode: '411', customerId: 'p-1' });
        expect(suggestionBody(over('SUPPLIER', '-20.00'), euros, 'EUR', oneEach)?.targets[1]).toEqual({ kind: 'ON_ACCOUNT', amount: '-20.00', accountCode: '401', supplierId: 'p-1' });
        expect(suggestionBody(over('CUSTOMER', '20.00'), euros, 'EUR', [...oneEach, { code: '412', controlKind: 'RECEIVABLE' }])).toBeNull();
    });

    it('opens the hand form with its lines when a person has to complete it', () => {
        const start = handFormFromSuggestion(suggestion({ items: [item('SUPPLIER', '-100.00')], onAccount: { counterpartyId: 's-1', amount: '-20.00' } as BankSuggestionWire['onAccount'] }));
        expect(start.items).toEqual([{ openItemId: 'i-1', amount: '100.00' }]);
        expect(start.others).toEqual([{ kind: 'ON_ACCOUNT', accountCode: '', party: 'SUPPLIER:s-1', direction: 'OUT', amount: '20.00' }]);
        const customer = handFormFromSuggestion(suggestion({ onAccount: { counterpartyId: 'c-1', amount: '20.00' } as BankSuggestionWire['onAccount'] }));
        expect(customer.others[0]).toMatchObject({ party: 'CUSTOMER:c-1', direction: 'IN' });
        expect(handFormFromSuggestion(suggestion({})).others).toEqual([]);
    });
});

describe('the difference still to explain', () => {
    it('counts cash in its own direction and in the book\'s currency', () => {
        expect(handCashMinor(form(), ctxOf('300.00'))).toBe(30_000);
        expect(handCashMinor(form({ amount: '100' }), ctxOf('-300.00'))).toBe(-10_000);
        expect(handCashMinor(form({ amount: 'ten' }), ctxOf('300.00'))).toBeNull();
        expect(handCashMinor(form(), ctxOf('unread'))).toBeNull();
        const usd = ctxOf('100.00', { currency: 'USD' });
        expect(needsRate(usd)).toBe(true);
        expect(handCashMinor(form(), usd)).toBeNull();
        expect(handCashMinor(form({ rate: '0.92' }), usd)).toBe(9_200);
    });

    it('adds up the lines typed so far, and nothing when one does not read', () => {
        const lines = form({ items: [{ openItemId: 'i-1', amount: '480.00' }, { openItemId: 'b-1', amount: '20.00' }, { openItemId: 'i-1', amount: ' ' }], others: [other(), other({ direction: 'IN', amount: '2.00' }), other({ amount: '' })] });
        expect(handPaidMinor(lines, ctxOf('300.00'))).toBe(48_000 - 2_000 - 150 + 200);
        expect(handPaidMinor(form({ items: [{ openItemId: 'i-1', amount: 'x' }] }), ctxOf('300.00'))).toBeNull();
        expect(handPaidMinor(form({ others: [other({ amount: 'x' })] }), ctxOf('300.00'))).toBeNull();
        expect(handTotals(form({ others: [other({ amount: 'x' })] }), ctxOf('300.00'))).toBeNull();
        expect(handTotals(form({ items: [{ openItemId: 'i-1', amount: '300' }] }), ctxOf('300.00'))).toMatchObject({ difference: '0.00', balanced: true });
    });

    it('starts a line with what is unexplained, never more than the item has open', () => {
        expect(startingItemAmount(invoice(), form(), ctxOf('300.00'))).toBe('300.00');
        expect(startingItemAmount(invoice(), form(), ctxOf('900.00'))).toBe('480.00');
        // The money goes the other way, or cannot be told yet: the whole item.
        expect(startingItemAmount(bill, form(), ctxOf('300.00'))).toBe('120.00');
        expect(startingItemAmount(invoice(), form({ amount: 'x' }), ctxOf('300.00'))).toBe('480.00');
        expect(startingLine('FEE', form({ items: [{ openItemId: 'i-1', amount: '301.50' }] }), ctxOf('300.00'))).toMatchObject({ direction: 'OUT', amount: '1.50' });
        expect(startingLine('OTHER', form({ items: [{ openItemId: 'i-1', amount: '300' }] }), ctxOf('300.00'))).toMatchObject({ direction: 'IN', amount: '' });
        expect(startingLine('OTHER', form({ amount: 'x' }), ctxOf('-300.00'))).toMatchObject({ direction: 'OUT', amount: '' });
    });

    it('says what an item keeps open, or nothing when the line pays too much', () => {
        expect(leftOpenAfter(invoice(), '300')).toBe('180.00');
        expect(leftOpenAfter(bill, '20')).toBe('-100.00');
        expect(leftOpenAfter(invoice(), '480.01')).toBeNull();
        expect(leftOpenAfter(invoice(), '')).toBeNull();
    });
});

describe('a match made by hand', () => {
    const paid = [{ openItemId: 'i-1', amount: '300.00' }];

    it.each<[string, Partial<HandForm>, HandMatchContext]>([
        ['amount', { amount: 'x', items: paid }, ctxOf('300.00')],
        ['tooMuch', { amount: '300.01', items: paid }, ctxOf('300.00')],
        ['rate', { items: paid }, ctxOf('300.00', { currency: 'USD' })],
        ['lines', {}, ctxOf('300.00')],
        ['itemAmount', { items: [{ openItemId: 'i-1', amount: '' }] }, ctxOf('300.00')],
        ['itemAmount', { items: [{ openItemId: 'gone', amount: '1' }] }, ctxOf('300.00')],
        ['itemTooMuch', { items: [{ openItemId: 'i-1', amount: '480.01' }] }, ctxOf('900.00')],
        ['lineParty', { others: [other({ kind: 'ON_ACCOUNT' })] }, ctxOf('300.00')],
        ['lineAccount', { others: [other({ accountCode: '' })] }, ctxOf('300.00')],
        ['lineAmount', { others: [other({ amount: '' })] }, ctxOf('300.00')],
        ['balance', { items: paid }, ctxOf('300.01')],
    ])('names the first thing missing: %s', (missing, over, ctx) => {
        expect(handMatchBody(form(over), ctx, 'cmd-1')).toEqual({ ok: false, missing });
    });

    it('sends each line in its own direction and leaves out what was not given', () => {
        expect(handMatchBody(form({ items: paid }), ctxOf('300.00'), 'cmd-1')).toEqual({
            ok: true, body: { commandId: 'cmd-1', movements: [{ movementId: 'm-1' }], targets: [{ kind: 'OPEN_ITEM', openItemId: 'i-1', amount: '300.00' }] },
        });
        const full = handMatchBody(
            form({
                amount: '100', entryDay: '2026-03-10', fiscalReceiptRef: ' FR-1 ', note: ' part ', items: [{ openItemId: 'b-1', amount: '80.00' }],
                others: [other({ kind: 'ON_ACCOUNT', accountCode: '401', party: 'SUPPLIER:s-1', amount: '25.00' }), other({ kind: 'ON_ACCOUNT', accountCode: '411', party: 'CUSTOMER:c-1', direction: 'IN', amount: '5.00' })],
            }),
            ctxOf('-300.00'),
            'cmd-2',
        );
        expect(full).toEqual({
            ok: true,
            body: {
                commandId: 'cmd-2', movements: [{ movementId: 'm-1', amount: '-100.00' }], entryDay: '2026-03-10', fiscalReceiptRef: 'FR-1', note: 'part',
                targets: [
                    { kind: 'OPEN_ITEM', openItemId: 'b-1', amount: '-80.00' },
                    { kind: 'ON_ACCOUNT', accountCode: '401', amount: '-25.00', supplierId: 's-1' },
                    { kind: 'ON_ACCOUNT', accountCode: '411', amount: '5.00', customerId: 'c-1' },
                ],
            },
        });
    });

    it('carries the rate of a transaction in another currency', () => {
        const sent = handMatchBody(form({ amount: '100', rate: ' 0.92 ', items: [{ openItemId: 'i-1', amount: '92' }] }), ctxOf('100.00', { currency: 'USD' }), 'cmd-3');
        expect(sent).toMatchObject({ ok: true, body: { movements: [{ movementId: 'm-1', amount: '100.00', rate: '0.92' }] } });
    });

    it('is posted on the day asked for, else the latest day it touches', () => {
        const { items } = ctxOf('300.00');
        expect(handEntryDay({ entryDay: '2026-04-01', items: paid }, '2026-03-05', items)).toBe('2026-04-01');
        expect(handEntryDay({ entryDay: '', items: [...paid, { openItemId: 'b-1', amount: '1' }, { openItemId: 'gone', amount: '1' }] }, '2026-03-05', items)).toBe('2026-03-09');
    });
});

describe('a match made by hand that is not complete', () => {
    it('reads no total from a transaction or a line that does not read', () => {
        expect(handCashMinor(form(), ctxOf('n/a'))).toBeNull();
        expect(handCashMinor(form({ amount: '0' }), ctxOf('480.00'))).toBeNull();
        expect(handTotals(form({ others: [other({ amount: 'x' })] }), ctxOf('480.00'))).toBeNull();
        expect(handPaidMinor(form({ items: [{ openItemId: 'i-1', amount: 'x' }] }), ctxOf('480.00'))).toBeNull();
    });

    it('starts an item at all it has open while the total cannot be told, or runs the other way', () => {
        expect(startingItemAmount(invoice(), form({ amount: 'x' }), ctxOf('100.00'))).toBe('480.00');
        expect(startingItemAmount(bill, form(), ctxOf('100.00'))).toBe('120.00');
        expect(startingItemAmount(invoice({ open: 'n/a' }), form(), ctxOf('100.00'))).toBe('0.00');
    });

    it('keeps part of a payment out signed as money out', () => {
        const made = handMatchBody(form({ amount: '50.00', items: [{ openItemId: 'b-1', amount: '50.00' }] }), ctxOf('-120.00'), 'k');
        expect(made).toMatchObject({ ok: true, body: { movements: [{ movementId: 'm-1', amount: '-50.00' }], targets: [{ kind: 'OPEN_ITEM', amount: '-50.00' }] } });
    });

    it('writes money kept on a supplier account to that supplier', () => {
        const line = other({ kind: 'ON_ACCOUNT', accountCode: '401', party: 'SUPPLIER:s-1', amount: '120.00' });
        expect(handMatchBody(form({ others: [line] }), ctxOf('-120.00'), 'k')).toMatchObject({ ok: true, body: { targets: [{ supplierId: 's-1', amount: '-120.00' }] } });
    });

    it('takes no more than a transaction with nothing readable left', () => {
        expect(handMatchBody(form({ amount: '1.00' }), ctxOf('n/a'), 'k')).toEqual({ ok: false, missing: 'tooMuch' });
        expect(handMatchBody(form({ items: [{ openItemId: 'gone', amount: '1.00' }] }), ctxOf('1.00'), 'k')).toEqual({ ok: false, missing: 'itemAmount' });
    });

    it('is posted on the day asked for, else on the latest day it touches', () => {
        const items = ctxOf('1.00').items;
        const lines = [{ openItemId: 'b-1', amount: '' }, { openItemId: 'i-1', amount: '' }, { openItemId: 'gone', amount: '' }];
        expect(handEntryDay(form({ items: lines }), '2026-03-05', items)).toBe('2026-03-09');
        expect(handEntryDay(form({ items: lines, entryDay: '2026-03-31' }), '2026-03-05', items)).toBe('2026-03-31');
    });
});
