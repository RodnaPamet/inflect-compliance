/**
 * The ERP module's home: a book's own figures, read from its posted journals.
 *
 * It totals the same trial balance the general ledger shows
 * (`getErpTrialBalance`), over every period of the book, so the two never
 * disagree. Each currency keeps its own totals and nothing is converted. A
 * book with nothing posted returns no figures, which the page says in words:
 * it is never shown as zeros.
 */
import type { RequestContext } from '@/app-layer/types';
import { AppError } from '@/lib/errors/types';
import { listErpBooks } from './books';
import { getErpTrialBalance } from './ledger-reports';

export interface ErpOverviewCurrency {
    currency: string;
    /** Accounts with at least one posted line in this currency. */
    accounts: number;
    /** Turnover over the whole window, as decimal text. */
    debit: string;
    credit: string;
    balanced: boolean;
}

export interface ErpOverview {
    /** The book the figures are of; null while the company has none. */
    book: { id: string; code: string; entityLabel: string } | null;
    /** The company's other books, which the ledger shows. */
    otherBooks: number;
    /** The book's first to last period; null while it has none. */
    window: { from: string; to: string } | null;
    /** The book has more accounts than one trial balance holds: no figure is known. */
    tooLarge: boolean;
    currencies: ErpOverviewCurrency[];
}

function isTooLarge(err: unknown): boolean {
    if (!(err instanceof AppError)) return false;
    return (err.details as { reason?: unknown } | undefined)?.reason === 'ERP_REPORT_TOO_LARGE';
}

/**
 * The figures of the book the ledger opens on: the newest open book, else the
 * newest one. Takes `erp_accounting.view`, asked by both reads.
 */
export async function getErpOverview(ctx: RequestContext): Promise<ErpOverview> {
    const books = await listErpBooks(ctx);
    const book = books.find((b) => b.status === 'OPEN') ?? books[0];
    if (!book) return { book: null, otherBooks: 0, window: null, tooLarge: false, currencies: [] };
    const shown = {
        book: { id: book.id, code: book.code, entityLabel: book.entityLabel },
        otherBooks: books.length - 1,
    };
    try {
        const trial = await getErpTrialBalance(ctx, book.id);
        return {
            ...shown,
            window: trial.window,
            tooLarge: false,
            currencies: trial.currencies.map((c) => ({
                currency: c.currency,
                accounts: c.rows.length,
                debit: c.totals.debit,
                credit: c.totals.credit,
                balanced: c.balanced,
            })),
        };
    } catch (err) {
        if (!isTooLarge(err)) throw err;
        return { ...shown, window: null, tooLarge: true, currencies: [] };
    }
}
