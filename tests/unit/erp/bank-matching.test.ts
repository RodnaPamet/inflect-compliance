/**
 * P20.2 — what a bank transaction probably paid, and why. Uncertain and tied
 * proposals are named as such; nothing is guessed from an order.
 */
import { evidenceFor, matchScore, namesDocument, namesParty, suggestMatches, type MatchContext, type MatchItem, type MatchMovement } from '@/lib/erp/bank-matching';

const mv = (over: Partial<MatchMovement> = {}): MatchMovement => ({
    id: 'm1', bankAccountId: 'A', bookingDay: '2026-02-18', currency: 'EUR', remainingMinor: 30000, signedMinor: 30000, reference: null, narrative: null, payer: null, payerAccountHash: null, ...over,
});
const item = (id: string, openMinor: number, over: Partial<MatchItem> = {}): MatchItem => ({
    id, counterpartyId: 'c1', counterpartyName: 'Buyer OOD', openMinor, currency: 'EUR', documentRef: `000000000${id.slice(-1)}`, entryDay: '2026-02-02', dueDay: '2026-02-20', ...over,
});
const ctx = (over: Partial<MatchContext> = {}): MatchContext => ({
    items: [], knownAccounts: new Map(), otherMovements: [], ownAccountHashes: new Set(), paid: [], bookCurrency: 'EUR', ...over,
});

describe('what a payment names', () => {
    test.each([
        ['0000000120', 'Invoice 120', null, true], ['0000000120', null, 'плащане ф-ра 0000000120/02.02', true], ['0000000012', 'INV 120', null, false],
        ['0000000120', 'INV 1201', null, false], ['0000000012', '12', null, true], ['0000000012', 'Invoice 12', null, true], ['0000000012', null, 'room 12', false], ['AB-77-X', 'pay ab 77 x', null, false],
        ['AB77X', 'pay AB77X now', null, true], [null, '1', null, false], ['0000000120', null, null, false],
    ])('%s in %s / %s', (doc, ref, text, named) => expect(namesDocument(doc, ref, text)).toBe(named));

    test('a party by every word of its name, legal form aside', () => {
        expect(namesParty('Buyer OOD', 'BUYER LTD SOFIA')).toBe(true);
        expect(namesParty('Buyer Trade OOD', 'Buyer')).toBe(false);
        expect(namesParty('ООД', 'Някой')).toBe(false);
    });
});

test('€300 against €480: a part payment, with what stays due', () => {
    const [s] = suggestMatches(mv({ reference: 'INV 0000000007', payer: 'Buyer' }), ctx({ items: [item('i7', 48000)] }));
    expect(s).toMatchObject({ kind: 'ITEMS', certainty: 'STRONG', items: [{ openItemId: 'i7', amountMinor: 30000, leavesOpenMinor: 18000 }], onAccount: null });
    expect(s.reasons).toEqual(['REFERENCE', 'AMOUNT_PARTIAL', 'COUNTERPARTY_NAME', 'DATE_NEAR']);
});

test('two invoices of one amount are tied: a person tells them apart', () => {
    const all = suggestMatches(mv({ payer: 'Buyer' }), ctx({ items: [item('i1', 30000), item('i2', 30000)] }));
    expect(all.slice(0, 2).map((s) => s.certainty)).toEqual(['TIED', 'TIED']);
    // The payment's reference unties them.
    const [named] = suggestMatches(mv({ payer: 'Buyer', reference: '0000000002' }), ctx({ items: [item('i1', 30000), item('i2', 30000)] }));
    expect(named).toMatchObject({ certainty: 'STRONG', items: [{ openItemId: 'i2' }] });
});

test('an amount alone is unsure, never strong', () => {
    expect(suggestMatches(mv(), ctx({ items: [item('i1', 30000)] }))).toMatchObject([{ certainty: 'UNSURE', reasons: ['AMOUNT_EXACT', 'DATE_NEAR'] }]);
    expect(suggestMatches(mv(), ctx({ items: [item('i1', 29999)] }))).toEqual([]);
});

test('one payment for several invoices; more than is owed stays on account', () => {
    const items = [item('i1', 10000), item('i2', 20000, { dueDay: '2026-02-25' }), item('i3', 5000, { dueDay: '2026-03-25' })];
    const [combined] = suggestMatches(mv({ payer: 'Buyer' }), ctx({ items }));
    expect(combined).toMatchObject({ items: [{ openItemId: 'i1', amountMinor: 10000 }, { openItemId: 'i2', amountMinor: 20000 }], onAccount: null });
    expect(combined.reasons).toEqual(expect.arrayContaining(['AMOUNT_EXACT', 'AMOUNT_COMBINED']));
    const [over] = suggestMatches(mv({ reference: '0000000001' }), ctx({ items: [items[0]] }));
    expect(over).toMatchObject({ reasons: expect.arrayContaining(['AMOUNT_OVER']), onAccount: { counterpartyId: 'c1', amountMinor: 20000 } });
});

test('money out pays payables, never receivables', () => {
    const items = [item('i1', 30000), item('i2', -30000, { counterpartyId: 's1', counterpartyName: 'Seller EOOD' })];
    expect(suggestMatches(mv({ remainingMinor: -30000, signedMinor: -30000, payer: 'SELLER' }), ctx({ items }))).toMatchObject([{ items: [{ openItemId: 'i2', amountMinor: -30000 }] }]);
});

test('an account paid from before is evidence; another\'s is not', () => {
    const c = ctx({ items: [item('i1', 48000)], knownAccounts: new Map([['c1', new Set(['h1'])]]) });
    expect(suggestMatches(mv({ payerAccountHash: 'h1' }), c)[0].reasons).toContain('COUNTERPARTY_ACCOUNT');
    expect(suggestMatches(mv({ payerAccountHash: 'h2' }), c)).toEqual([]);
});

test('a transfer between own accounts pairs both sides', () => {
    const other = mv({ id: 'm2', bankAccountId: 'B', remainingMinor: -30000, signedMinor: -30000, bookingDay: '2026-02-17', payerAccountHash: 'own-a' });
    expect(suggestMatches(mv(), ctx({ otherMovements: [other], ownAccountHashes: new Set(['own-a']) }))).toMatchObject([{ kind: 'TRANSFER', certainty: 'STRONG', transferMovementId: 'm2' }]);
    expect(suggestMatches(mv(), ctx({ otherMovements: [{ ...other, payerAccountHash: null }] }))).toMatchObject([{ kind: 'TRANSFER', certainty: 'UNSURE' }]);
    for (const no of [{ bankAccountId: 'A' }, { currency: 'USD' }, { remainingMinor: -30001 }, { bookingDay: '2026-02-10' }]) expect(suggestMatches(mv(), ctx({ otherMovements: [{ ...other, ...no }] }))).toEqual([]);
});

test('a payment sent back names the one it reverses', () => {
    const paid = { id: 'k1', cashMinor: 30000, bankAccountId: 'A', bookingDay: '2026-02-10', reference: 'INV 0000000007', externalId: 'TX-900', payerAccountHash: 'h1' };
    const back = mv({ remainingMinor: -30000, signedMinor: -30000, narrative: 'Return of TX 900' });
    expect(suggestMatches({ ...back, payerAccountHash: 'h1' }, ctx({ paid: [paid] }))).toMatchObject([{ kind: 'RETURN', returnsMatchId: 'k1' }]);
    // The same amount out with nothing to tie it is not a return.
    expect(suggestMatches(mv({ remainingMinor: -30000, signedMinor: -30000 }), ctx({ paid: [paid] }))).toEqual([]);
    expect(suggestMatches({ ...back, payerAccountHash: 'h1', bookingDay: '2026-02-09' }, ctx({ paid: [paid] }))).toEqual([]);
});

test('another currency is offered by name only: the rate is a person\'s', () => {
    const usd = mv({ currency: 'USD', reference: '0000000007' });
    const [s] = suggestMatches(usd, ctx({ items: [item('i7', 28000), item('i8', 30000)] }));
    expect(s.reasons).toContain('CURRENCY_DIFFERS');
    expect(s.reasons).not.toContain('AMOUNT_EXACT');
    expect(suggestMatches({ ...usd, reference: null }, ctx({ items: [item('i8', 30000)] }))).toEqual([]);
});

test('nothing left, nothing offered; a score never passes 100', () => {
    expect(suggestMatches(mv({ remainingMinor: 0 }), ctx({ items: [item('i1', 30000)] }))).toEqual([]);
    expect(matchScore(['REFERENCE', 'AMOUNT_EXACT', 'AMOUNT_COMBINED', 'COUNTERPARTY_ACCOUNT', 'COUNTERPARTY_NAME', 'DATE_NEAR'])).toBe(100);
});

describe('what cannot be the other side of a transfer or a return', () => {
    const out = (over: Partial<MatchMovement> = {}) => mv({ id: 'm2', bankAccountId: 'B', signedMinor: -30000, remainingMinor: -30000, ...over });

    test('the same account, another currency, another amount or a day too far', () => {
        for (const over of [{ bankAccountId: 'A' }, { currency: 'USD' }, { remainingMinor: -29999 }, { bookingDay: '2026-02-24' }, { id: 'm1' }]) {
            expect(suggestMatches(mv(), ctx({ otherMovements: [out(over)] }))).toEqual([]);
        }
        expect(suggestMatches(mv({ reference: 'T-9' }), ctx({ otherMovements: [out({ reference: 't 9', bookingDay: '2026-02-20' })] })))
            .toMatchObject([{ kind: 'TRANSFER', certainty: 'UNSURE', reasons: ['AMOUNT_EXACT', 'REFERENCE'] }]);
    });

    test('a return needs the payment it returns: same account, whole amount, not later, and something naming it', () => {
        const paid = { id: 'p1', cashMinor: -30000, bankAccountId: 'A', bookingDay: '2026-02-10', reference: 'PAY-778', externalId: null, payerAccountHash: 'h' };
        const found = (m: Partial<MatchMovement>, p: Partial<typeof paid> = {}) => suggestMatches(mv(m), ctx({ paid: [{ ...paid, ...p }] }));
        expect(found({ payerAccountHash: 'h' })).toMatchObject([{ kind: 'RETURN', returnsMatchId: 'p1', reasons: ['AMOUNT_EXACT', 'REVERSES_PAYMENT', 'COUNTERPARTY_ACCOUNT'] }]);
        expect(found({ narrative: 'returned PAY-778' })).toMatchObject([{ kind: 'RETURN', certainty: 'STRONG' }]);
        expect(found({})).toEqual([]);
        expect(found({ payerAccountHash: 'h', signedMinor: 50000 })).toEqual([]);
        for (const p of [{ bankAccountId: 'B' }, { cashMinor: -1 }, { bookingDay: '2026-02-19' }]) expect(found({ payerAccountHash: 'h' }, p)).toEqual([]);
    });
});

test('nothing left to match suggests nothing, and no evidence is no reason', () => {
    expect(suggestMatches(mv({ remainingMinor: 0 }), ctx({ items: [item('i1', 30000)] }))).toEqual([]);
    expect(evidenceFor(mv(), [], 30000, ctx())).toEqual([]);
});

test('a payer who owes several invoices pays the oldest due first, an undated one by its own day', () => {
    const items = [item('i3', 10000, { dueDay: '2026-03-20' }), item('i1', 10000, { dueDay: null, entryDay: '2026-01-05' }), item('i2', 20000, { dueDay: '2026-02-20' })];
    const all = suggestMatches(mv({ payer: 'Buyer' }), ctx({ items }), 20);
    expect(all.find((s) => s.items.length === 2)?.items).toEqual([
        { openItemId: 'i1', amountMinor: 10000, leavesOpenMinor: 0 }, { openItemId: 'i2', amountMinor: 20000, leavesOpenMinor: 0 },
    ]);
    // Two due the same day keep one order whatever order they were read in.
    const tie = [item('i5', 10000), item('i4', 10000), item('i6', 10000)];
    const every = (list: MatchItem[]) => suggestMatches(mv({ payer: 'Buyer' }), ctx({ items: list }), 20).find((s) => s.items.length === 3)?.items.map((i) => i.openItemId);
    expect([every(tie), every([...tie].reverse())]).toEqual([['i4', 'i5', 'i6'], ['i4', 'i5', 'i6']]);
});
