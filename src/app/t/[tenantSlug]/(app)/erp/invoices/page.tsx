import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { erpLedgerAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { listErpSalesDocuments } from '@/app-layer/usecases/erp/sales-documents';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { INVOICE_PAGE_SIZE, invoiceListPath, kindOf, statusOf } from '@/lib/erp/invoices-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { stockDayOf } from '@/lib/erp/stock';
import { InvoicesClient } from './InvoicesClient';

export const dynamic = 'force-dynamic';

/**
 * The invoices and notes a company issued, newest first, for one book at a
 * time. The first page is read here through the usecase the API uses; the
 * browser then asks the API for the same list. Writing an invoice takes the
 * books' own key, a person and an open book, as the usecase asks.
 */
export default async function ErpInvoicesPage({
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
    const status = statusOf(first(sp.status));
    const kind = kindOf(first(sp.kind));
    const page = book ? await listErpSalesDocuments(ctx, { bookId: book.id, status, kind, limit: INVOICE_PAGE_SIZE }) : null;
    // Only what the URL says: a book the server chose by itself is not a filter.
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    if (kind) serverFilters.kind = kind;
    return (
        <InvoicesClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel }))}
            initialBookId={book?.id ?? null}
            initial={page ? toWire(page) : null}
            initialPath={book ? invoiceListPath(book.id, { status, kind }) : null}
            serverFilters={serverFilters}
            writableBookIds={books.filter((b) => erpLedgerAffordances(ctx, b).draft).map((b) => b.id)}
            canAddCustomers={holdsErpKey(ctx, 'records_manage') && isErpPerson(ctx)}
            today={stockDayOf(new Date())}
        />
    );
}
