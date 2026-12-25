/**
 * The ERP home's figures come from the company's own books, and a book that
 * has none says so rather than reading as zeros. The reads themselves are
 * exercised over posted journals in `tests/integration/erp-overview.test.ts`.
 */
const mockListBooks = jest.fn();
const mockTrialBalance = jest.fn();
jest.mock('@/app-layer/usecases/erp/books', () => ({ listErpBooks: (...a: unknown[]) => mockListBooks(...a) }));
jest.mock('@/app-layer/usecases/erp/ledger-reports', () => ({ getErpTrialBalance: (...a: unknown[]) => mockTrialBalance(...a) }));

import { getErpOverview } from '@/app-layer/usecases/erp/overview';
import { badRequest } from '@/lib/errors/types';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('READER');
const book = (id: string, status: 'OPEN' | 'ARCHIVED') => ({ id, code: id.toUpperCase(), entityLabel: `Company ${id}`, status });
const totals = (debit: string, credit: string) => ({ debit, credit, openingDebit: '0.00', openingCredit: '0.00', closingDebit: debit, closingCredit: credit });
const trial = (currencies: unknown[], window: unknown = { from: '2026-01', to: '2026-12' }) => ({ bookId: 'b1', window, currencies, postingActive: true });

beforeEach(() => {
    mockListBooks.mockReset();
    mockTrialBalance.mockReset();
});

describe('getErpOverview', () => {
    it('a company with no book has no figures, and no trial balance is read', async () => {
        mockListBooks.mockResolvedValue([]);
        expect(await getErpOverview(ctx)).toEqual({ book: null, otherBooks: 0, window: null, tooLarge: false, currencies: [] });
        expect(mockTrialBalance).not.toHaveBeenCalled();
    });

    it('reads the newest open book and keeps each currency apart', async () => {
        mockListBooks.mockResolvedValue([book('b3', 'ARCHIVED'), book('b2', 'OPEN'), book('b1', 'OPEN')]);
        mockTrialBalance.mockResolvedValue(trial([
            { currency: 'BGN', rows: [{}, {}], totals: totals('100.00', '100.00'), balanced: true },
            { currency: 'EUR', rows: [{}, {}, {}], totals: totals('50.00', '49.00'), balanced: false },
        ]));
        expect(await getErpOverview(ctx)).toEqual({
            book: { id: 'b2', code: 'B2', entityLabel: 'Company b2' },
            otherBooks: 2,
            window: { from: '2026-01', to: '2026-12' },
            tooLarge: false,
            currencies: [
                { currency: 'BGN', accounts: 2, debit: '100.00', credit: '100.00', balanced: true },
                { currency: 'EUR', accounts: 3, debit: '50.00', credit: '49.00', balanced: false },
            ],
        });
        expect(mockTrialBalance).toHaveBeenCalledWith(ctx, 'b2');
    });

    it('falls back to the newest book when none is open', async () => {
        mockListBooks.mockResolvedValue([book('b2', 'ARCHIVED'), book('b1', 'ARCHIVED')]);
        mockTrialBalance.mockResolvedValue(trial([], null));
        expect(await getErpOverview(ctx)).toMatchObject({ book: { id: 'b2' }, window: null, currencies: [] });
    });

    it('says a book is too large for one trial balance, with no figure', async () => {
        mockListBooks.mockResolvedValue([book('b1', 'OPEN')]);
        mockTrialBalance.mockRejectedValue(badRequest('Too many accounts for one trial balance.', { reason: 'ERP_REPORT_TOO_LARGE' }));
        expect(await getErpOverview(ctx)).toMatchObject({ book: { id: 'b1' }, tooLarge: true, currencies: [] });
    });

    it.each([
        ['another refusal', badRequest('No such period.', { reason: 'ERP_PERIOD_UNKNOWN' })],
        ['a refusal with no reason', badRequest('No.')],
        ['a failure', new TypeError('connection lost')],
    ])('%s is not hidden', async (_name, err) => {
        mockListBooks.mockResolvedValue([book('b1', 'OPEN')]);
        mockTrialBalance.mockRejectedValue(err);
        await expect(getErpOverview(ctx)).rejects.toBe(err);
    });
});
