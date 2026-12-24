import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { ParallelRunClient } from './ParallelRunClient';

export const dynamic = 'force-dynamic';

/**
 * One trial month (Inflect Business P27.2): what is compared with the former
 * system, what differs and why, and what a sign-off still waits for. The read
 * says what this person may do.
 */
export default async function ErpParallelRunPage({ params }: { params: Promise<{ tenantSlug: string; runId: string }> }) {
    const { tenantSlug, runId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const [detail, books] = await Promise.all([
        getErpParallelRun(ctx, runId).catch((err: unknown) => {
            if (err instanceof NotFoundError) return null;
            throw err;
        }),
        listErpBooks(ctx),
    ]);
    if (!detail) notFound();
    const book = books.find((b) => b.id === detail.run.bookId);
    return <ParallelRunClient view={toWire(detail)} bookLabel={book ? `${book.code} · ${book.entityLabel}` : ''} archived={book?.status !== 'OPEN'} userId={ctx.userId} />;
}
