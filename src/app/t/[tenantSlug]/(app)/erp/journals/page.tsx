import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpJournals } from '@/app-layer/usecases/erp/journals';
import { erpLedgerAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_JOURNAL_KINDS, ERP_JOURNAL_STATUSES, ERP_LEDGER_PAGE_SIZE, isPeriodText, journalListPath, toWire } from '@/lib/erp/ledger-ui';
import { JournalsClient } from './JournalsClient';

export const dynamic = 'force-dynamic';

/**
 * The journals of an ERP book (Inflect Business P15.3b), newest first, read
 * through the usecase the API uses for the book and filters in the URL. A
 * person holding `erp_accounting.accounting_manage` is offered a new journal;
 * an API key never is (`erpLedgerAffordances`).
 */
export default async function ErpJournalsPage({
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
    const status = (ERP_JOURNAL_STATUSES as readonly string[]).find((s) => s === first(sp.status));
    const kind = (ERP_JOURNAL_KINDS as readonly string[]).find((k) => k === first(sp.kind));
    const period = isPeriodText(first(sp.period)) ? (first(sp.period) as string) : undefined;

    let periods: string[] = [];
    let page = null;
    if (book) {
        const detail = await getErpBook(ctx, book.id);
        periods = detail.periods.map((p) => p.periodCode);
        page = await listErpJournals(ctx, book.id, {
            status: status as 'DRAFT' | 'POSTED' | 'DISCARDED' | undefined,
            kind: kind as 'MANUAL' | 'OPENING' | 'SOURCE' | 'REVERSAL' | undefined,
            periodCode: period,
            limit: ERP_LEDGER_PAGE_SIZE,
        });
    }
    const serverFilters: Record<string, string> = {};
    // Only what the URL says: the browser reads its filters from the URL, so a
    // book the server chose by itself would be a filter only the server has.
    if (book && asked === book.id) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    if (kind) serverFilters.kind = kind;
    if (period) serverFilters.period = period;

    return (
        <JournalsClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status })))}
            initialBookId={book?.id ?? null}
            initialPeriods={periods}
            initial={page ? toWire(page) : null}
            initialPath={book ? journalListPath(book.id, { status, kind, periodCode: period }) : null}
            serverFilters={serverFilters}
            draftBookIds={books.filter((b) => erpLedgerAffordances(ctx, b).draft).map((b) => b.id)}
        />
    );
}
