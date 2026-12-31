/**
 * The book lock is one key, taken one way. The database triggers that guard a
 * book's rows lock `hashtext('erp-book:' || "bookId")`, so the key spelled here
 * must stay that string, or a usecase and a trigger would no longer wait for
 * each other.
 */
import { erpBookLockKey, lockErpBook } from '@/app-layer/usecases/erp/book-lock';
import type { PrismaTx } from '@/lib/db-context';

describe('the ERP book lock', () => {
    it('is the key the database triggers take', () => {
        expect(erpBookLockKey('book_123')).toBe('erp-book:book_123');
    });

    it('takes a transaction-scoped advisory lock on that key, once', async () => {
        const executeRawUnsafe = jest.fn().mockResolvedValue(1);
        const db = { $executeRawUnsafe: executeRawUnsafe } as unknown as PrismaTx;

        await lockErpBook(db, 'book_123');

        expect(executeRawUnsafe).toHaveBeenCalledTimes(1);
        expect(executeRawUnsafe).toHaveBeenCalledWith(
            'SELECT pg_advisory_xact_lock(hashtext($1))',
            'erp-book:book_123',
        );
    });
});
