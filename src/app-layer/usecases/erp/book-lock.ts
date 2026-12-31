/**
 * The book's advisory lock, `erp-book:<id>`.
 *
 * Every write that posts to a book, or decides on what a book holds, takes it
 * first in its transaction: journals, sales and bills, open items, routing, bank
 * matches, payments, tax, the month close and filings. The database triggers that
 * guard a book's rows take the same key (`hashtext('erp-book:' || "bookId")`), so
 * the key is spelled here once and nowhere else in TypeScript
 * (`tests/guards/erp-book-lock-single-seam.test.ts`).
 */
import type { PrismaTx } from '@/lib/db-context';

/** The advisory-lock key of one book. */
export function erpBookLockKey(bookId: string): string {
    return `erp-book:${bookId}`;
}

/** Takes the book's lock for the rest of the transaction. */
export async function lockErpBook(db: PrismaTx, bookId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', erpBookLockKey(bookId));
}
