import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook } from '@/app-layer/usecases/erp/books';
import { erpLedgerAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { getErpSalesDocumentPage } from '@/app-layer/usecases/erp/sales-documents';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { stockDayOf } from '@/lib/erp/stock';
import { InvoiceClient } from './InvoiceClient';

export const dynamic = 'force-dynamic';

/**
 * One invoice, credit note or debit note: what it says, what corrected it,
 * its entries in the ledger, and the steps the server would take from this
 * person now. A document of another workspace is a 404 here as in the API.
 */
export default async function ErpInvoicePage({ params }: { params: Promise<{ tenantSlug: string; documentId: string }> }) {
    const { tenantSlug, documentId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    let detail;
    try {
        detail = await getErpSalesDocumentPage(ctx, documentId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const { document } = detail;
    const book = await getErpBook(ctx, document.bookId);
    const manage = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    const issued = document.status === 'ISSUED';
    return (
        <InvoiceClient
            detail={toWire(detail)}
            policies={book.policies.map((p) => ({ effectiveFrom: p.effectiveFrom, vatStatus: p.vatStatus, status: p.status }))}
            can={{
                post: manage && issued && detail.journals.length === 0 && document.journalId === null && erpLedgerAffordances(ctx, book).postingActive,
                note: manage && issued && document.kind === 'INVOICE' && book.status === 'OPEN',
                void: manage && detail.voidBlock === null,
            }}
            today={stockDayOf(new Date())}
        />
    );
}
