import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { readErpStanding } from '@/app-layer/usecases/erp/standing';
import { InlineNotice } from '@/components/ui/inline-notice';
import { logger } from '@/lib/observability/logger';

/** What a page shows when the standing cannot be read: nothing, and the page itself still opens. */
async function standingOf(tenantSlug: string) {
    try {
        const ctx = await getTenantCtx({ tenantSlug });
        const standing = await readErpStanding(ctx);
        return standing && { ...standing, opensRestore: holdsErpKey(ctx, 'view') };
    } catch (err) {
        logger.warn('erp standing unread', { component: 'erp', error: err instanceof Error ? err.name : 'unknown' });
        return null;
    }
}

/** Said above every ERP page (Inflect Business P27): a rehearsal workspace, and ERP on hold after a restore. */
export async function ErpStandingBanner({ tenantSlug }: { tenantSlug: string }) {
    const standing = await standingOf(tenantSlug);
    if (!standing || (!standing.rehearsal && !standing.held)) return null;
    const t = await getTranslations('modules');
    return (
        <div className="mb-default space-y-compact" id="erp-standing">
            {standing.rehearsal && (
                <InlineNotice variant="info" id="erp-standing-rehearsal">
                    {t('erp.cutover.banner.rehearsal')}
                </InlineNotice>
            )}
            {standing.held && (
                <InlineNotice variant="warning" id="erp-standing-held">
                    {t('erp.cutover.banner.held')}{' '}
                    {standing.opensRestore && (
                        <Link href={`/t/${tenantSlug}/erp/cutover?view=restore`} className="underline" prefetch={false}>
                            {t('erp.cutover.banner.open')}
                        </Link>
                    )}
                </InlineNotice>
            )}
        </div>
    );
}
