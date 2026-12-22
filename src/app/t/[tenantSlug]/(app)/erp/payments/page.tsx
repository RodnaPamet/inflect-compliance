import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpPaymentBatches } from '@/app-layer/usecases/erp/payment-batches';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { batchKindOf, batchStatusOf, paymentBatchesPath } from '@/lib/erp/payment-ui';
import { PaymentBatchesClient } from './PaymentBatchesClient';

export const dynamic = 'force-dynamic';

/**
 * The payment batches of an ERP book (Inflect Business P21.4): what is being
 * prepared, what waits for approval and what was sent to the bank. Refused,
 * as the API refuses it, to a reader without both the accounting key and the
 * payments one. `?book=` names the book, else the first open one.
 */
export default async function ErpPaymentBatchesPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!mayReadErpTreasury(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.payments.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const status = batchStatusOf(first(sp.status));
    const kind = batchKindOf(first(sp.kind));
    const page = book ? await listErpPaymentBatches(ctx, book.id, { status, kind, limit: ERP_LEDGER_PAGE_SIZE }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    if (kind) serverFilters.kind = kind;

    return (
        <PaymentBatchesClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, prepare: erpTreasuryAffordances(ctx, b).prepare })))}
            initialBookId={book?.id ?? null}
            initial={page ? toWire(page) : null}
            initialPath={book ? paymentBatchesPath(book.id, { status, kind }) : null}
            serverFilters={serverFilters}
            payroll={erpTreasuryAffordances(ctx, book).payroll}
        />
    );
}
