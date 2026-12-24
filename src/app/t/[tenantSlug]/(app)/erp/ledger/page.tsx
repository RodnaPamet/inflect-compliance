import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { erpLedgerAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { AppError } from '@/lib/errors/types';
import { isPeriodText, toWire, trialBalancePath } from '@/lib/erp/ledger-ui';
import { LedgerClient } from './LedgerClient';

export const dynamic = 'force-dynamic';

function reasonOf(err: unknown): string | null {
    if (!(err instanceof AppError) || err.status !== 400) return null;
    const details = err.details as { reason?: unknown } | undefined;
    return typeof details?.reason === 'string' ? details.reason : null;
}

/**
 * The ERP general ledger (Inflect Business P15.3b): a book's trial balance
 * and turnover over a window of periods, read from posted journals through
 * the usecase the API uses. Reading it takes `erp_accounting.view`; without
 * it the page says so rather than showing an empty book. The first read is
 * here, for the book and window in the URL; the browser then asks the API
 * for the same report.
 */
export default async function ErpLedgerPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const from = isPeriodText(first(sp.from)) ? (first(sp.from) as string) : null;
    const to = isPeriodText(first(sp.to)) ? (first(sp.to) as string) : null;
    const currency = first(sp.currency);

    let detail = null;
    let trial = null;
    let refusal: string | null = null;
    if (book) {
        detail = await getErpBook(ctx, book.id);
        try {
            trial = await getErpTrialBalance(ctx, book.id, { from: from ?? undefined, to: to ?? undefined });
        } catch (err) {
            refusal = reasonOf(err);
            if (!refusal) throw err;
        }
    }
    const serverFilters: Record<string, string> = {};
    // Only what the URL says: the browser reads its filters from the URL, so a
    // book the server chose by itself would be a filter only the server has.
    if (book && asked === book.id) serverFilters.book = book.id;
    if (from) serverFilters.from = from;
    if (to) serverFilters.to = to;
    if (currency) serverFilters.currency = currency;

    return (
        <LedgerClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status })))}
            initialBookId={book?.id ?? null}
            initialPeriods={detail ? detail.periods.map((p) => p.periodCode) : []}
            initialTrial={trial ? toWire(trial) : null}
            initialPath={book ? trialBalancePath(book.id, { from, to }) : null}
            initialRefusal={refusal}
            serverFilters={serverFilters}
            can={erpLedgerAffordances(ctx, book)}
        />
    );
}
