import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpSuppliers } from '@/app-layer/usecases/erp/master-records';
import { holdsErpKey, isErpPerson, isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { listErpSupplierBills } from '@/app-layer/usecases/erp/supplier-bills';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { BILL_PAGE_SIZE, billListPath, billStatusOf } from '@/lib/erp/bills-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { BillsClient } from './BillsClient';
import { NoBookPage } from './NoBookPage';

export const dynamic = 'force-dynamic';

/** How many suppliers the filter offers. */
const SUPPLIER_OPTIONS = 100;

/**
 * Supplier bills (ERP), newest first, by the book, status and supplier in the
 * URL. The first page is read here through the usecase the API uses; the
 * browser then asks the API for the same list.
 */
export default async function ErpBillsPage({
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
    const askedBook = first(sp.book);
    const book = books.find((b) => b.id === askedBook) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const status = billStatusOf(first(sp.status));
    const askedSupplier = first(sp.supplier);
    const supplierId = askedSupplier && isErpRecordId(askedSupplier) ? askedSupplier : undefined;

    if (!book) return <NoBookPage of="bills" />;

    const [bills, suppliers] = await Promise.all([
        listErpSupplierBills(ctx, { bookId: book.id, status, supplierId, limit: BILL_PAGE_SIZE }),
        listErpSuppliers(ctx, { pageSize: SUPPLIER_OPTIONS }),
    ]);
    // The supplier the URL names is offered even when it is past the ones read.
    const named = bills.items.find((b) => b.supplierId === supplierId)?.supplier;
    const options = suppliers.items.map((s) => ({ id: s.id, label: s.legalName }));
    if (named && !options.some((o) => o.id === named.id)) options.unshift({ id: named.id, label: named.legalName });

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const serverFilters: Record<string, string> = {};
    if (book.id === askedBook) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    if (supplierId) serverFilters.supplier = supplierId;
    return (
        <BillsClient
            books={books.map((b) => ({ id: b.id, label: `${b.code} · ${b.entityLabel}` }))}
            defaultBookId={book.id}
            suppliers={options}
            suppliersCut={suppliers.nextCursor !== null}
            initial={toWire(bills)}
            initialPath={billListPath({ bookId: book.id, status, supplierId })}
            initialFilters={serverFilters}
            canManage={holdsErpKey(ctx, 'accounting_manage') && isErpPerson(ctx)}
            today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date())}
        />
    );
}
