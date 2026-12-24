/**
 * P20.1b — a feed page is read strictly, and the adapter can only read.
 */
import { BANK_FEED_ADAPTER_METHODS, readFeedPage } from '@/lib/erp/bank-feed/contract';
import { bankFeedAdapterFor } from '@/lib/erp/bank-feed/resolve';
import { scriptSyntheticBank, clearSyntheticBank } from '@/lib/erp/bank-feed/synthetic';

const TX = { id: 'T', bookingDay: '2026-02-05', amount: '300.00', reference: 'INV', payer: 'Buyer', payerAccount: 'X1' };
const PAGE = { accountIdentifier: 'BG', currency: 'EUR', fromDay: '2026-02-01', toDay: '2026-02-28', opening: '0.00', closing: '300.00', transactions: [TX] };

test('the adapter has a method to read and none to pay', () => {
    expect(Object.keys(bankFeedAdapterFor('SYNTHETIC')).sort()).toEqual([...BANK_FEED_ADAPTER_METHODS].sort());
});

test('a whole page reads', () => {
    expect(readFeedPage(PAGE)).toMatchObject({ openingMinor: 0, closingMinor: 30000, entries: [{ lineNo: 1, valueDay: '2026-02-05', signedMinor: 30000, externalId: 'T', narrative: null }] });
});

test.each([
    ['not an object', null], ['no account', { ...PAGE, accountIdentifier: 7 }], ['a number for a balance', { ...PAGE, closing: 300 }], ['a day that is none', { ...PAGE, toDay: '2026-02-30' }],
    ['no list', { ...PAGE, transactions: {} }], ['too many', { ...PAGE, transactions: Array(1001).fill(TX) }], ['an empty line', { ...PAGE, transactions: [null] }],
    ['a zero amount', { ...PAGE, transactions: [{ ...TX, amount: '0.00' }] }], ['another currency', { ...PAGE, transactions: [{ ...TX, currency: 'USD' }] }],
    ['a number for an id', { ...PAGE, transactions: [{ ...TX, id: 5 }] }], ['an id too long', { ...PAGE, transactions: [{ ...TX, id: 'x'.repeat(121) }] }], ['a bad day', { ...PAGE, transactions: [{ ...TX, bookingDay: 'x' }] }],
])('%s is refused', (_name, page) => expect(readFeedPage(page)).toBeNull());

test('an account nobody scripted has nothing new', async () => {
    const bank = bankFeedAdapterFor('SYNTHETIC');
    const grant = await bank.authorize({ identifier: 'A', currency: 'EUR', scope: 'TRANSACTIONS_READ', consentReference: 'r', validUntil: '2026-03-01' });
    if (!grant.ok) throw new Error('refused');
    expect(await bank.readPage(grant.value.token, null)).toEqual({ ok: true, value: { page: null, nextCursor: 'syn.0', more: false } });
    scriptSyntheticBank('A', { pages: [], failure: 'TIMEOUT' });
    expect(await bank.revoke(grant.value.token)).toEqual({ ok: false, failure: 'TIMEOUT' });
    clearSyntheticBank();
});
