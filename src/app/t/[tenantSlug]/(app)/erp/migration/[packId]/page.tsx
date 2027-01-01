import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-packs';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { isMigrationPackWire } from '@/lib/erp/cutover/migration-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { InternalError, NotFoundError } from '@/lib/errors/types';
import { PackClient } from './PackClient';

export const dynamic = 'force-dynamic';

/**
 * One set of records from the former system (Inflect Business P27.1): what it
 * holds, what is signed, what ERP took and whether the two agree. The usecase
 * says what this person may do (`can`).
 */
export default async function ErpMigrationPackPage({ params }: { params: Promise<{ tenantSlug: string; packId: string }> }) {
    const { tenantSlug, packId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const pack = await getErpMigrationPack(ctx, packId).catch((err: unknown) => {
        if (err instanceof NotFoundError) return null;
        throw err;
    });
    if (!pack) notFound();
    const initial = toWire(pack);
    if (!isMigrationPackWire(initial)) throw new InternalError('A stored ERP record is not in the shape it was written in.');
    return <PackClient initial={initial} />;
}
