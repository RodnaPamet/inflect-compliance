import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpCutover } from '@/app-layer/usecases/erp/cutover/views';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { NotFoundError } from '@/lib/errors/types';
import { CutoverDetailClient } from './CutoverDetailClient';

export const dynamic = 'force-dynamic';

/** One planned move to ERP (Inflect Business P27): its checklist, the frozen figures, who signed, and each area's start. */
export default async function ErpCutoverDetailPage({ params }: { params: Promise<{ tenantSlug: string; cutoverId: string }> }) {
    const { tenantSlug, cutoverId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const cutover = await getErpCutover(ctx, cutoverId).catch((err: unknown) => {
        if (err instanceof NotFoundError) return null;
        throw err;
    });
    if (!cutover) notFound();
    return <CutoverDetailClient cutover={toWire(cutover)} userId={ctx.userId} />;
}
