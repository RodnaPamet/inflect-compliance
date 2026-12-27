import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook } from '@/app-layer/usecases/erp/books';
import { readErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { erpTreasuryAffordances, mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { PaymentBatchClient } from './PaymentBatchClient';

export const dynamic = 'force-dynamic';

/**
 * One payment batch (Inflect Business P21.4): its payments, who approved it
 * and how it was sent. Read through the usecase the API uses, so a batch of
 * another workspace is a 404 here as there, and a salary batch comes without
 * its lines for a reader who may not read payroll.
 */
export default async function ErpPaymentBatchPage({ params }: { params: Promise<{ tenantSlug: string; batchId: string }> }) {
    const { tenantSlug, batchId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!mayReadErpTreasury(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.payments.forbidden')} />;
    }
    let batch;
    try {
        batch = await readErpPaymentBatch(ctx, batchId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const { prepare, payroll } = erpTreasuryAffordances(ctx, await getErpBook(ctx, batch.bookId));
    return <PaymentBatchClient key={batch.id} initial={toWire(batch)} prepare={prepare} payroll={payroll} />;
}
