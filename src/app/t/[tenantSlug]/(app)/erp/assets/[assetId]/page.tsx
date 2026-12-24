import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpAsset } from '@/app-layer/usecases/erp/assets/reads';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { AssetClient } from './AssetClient';

export const dynamic = 'force-dynamic';

/**
 * One fixed asset (Inflect Business P18): its components with their
 * accounting and tax schedules, who carries the cost, and every change. An
 * asset is read in its book, which the link names; a link without one is
 * looked for in each of the workspace's books.
 */
export default async function ErpAssetPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; assetId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, assetId } = await params;
    const named = (await searchParams).book;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const books = await listErpBooks(ctx);
    const asked = Array.isArray(named) ? named[0] : named;
    const found = books.filter((b) => b.id === asked);
    let asset: Awaited<ReturnType<typeof getErpAsset>> | null = null;
    for (const book of found.length > 0 ? found : books) {
        try {
            asset = await getErpAsset(ctx, book.id, assetId);
            break;
        } catch (err) {
            if (!(err instanceof NotFoundError)) throw err;
        }
    }
    if (!asset) notFound();
    const approver = await getErpCloseApproverSetting(ctx, { bookId: asset.bookId });
    const person = isErpPerson(ctx);
    return (
        <AssetClient
            asset={toWire(asset)}
            viewer={{
                userId: ctx.userId,
                manages: person && holdsErpKey(ctx, 'accounting_manage'),
                approves: person && holdsErpKey(ctx, 'accounting_approve'),
                onePersonAllowed: !approver.secondApprover,
            }}
        />
    );
}
