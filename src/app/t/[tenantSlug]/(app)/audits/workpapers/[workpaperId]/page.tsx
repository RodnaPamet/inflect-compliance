import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { WorkpaperDetailClient } from './WorkpaperDetailClient';

export const dynamic = 'force-dynamic';

/**
 * ONE OF THE AUDITOR AGENT'S WORKPAPERS (#6034) — Server Component.
 *
 * Thin: the data has one path, `GET /api/t/:slug/audits/workpapers/:id`, gated
 * as the list is. The page gate is the same rule as the route.
 */
export default async function WorkpaperDetailPage({
    params,
}: {
    params: Promise<{ tenantSlug: string; workpaperId: string }>;
}) {
    const { tenantSlug, workpaperId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    const audits = ctx.appPermissions.audits;

    if (!audits.manage && !audits.workpaper_view) {
        const t = await getTranslations('audits');
        return <ForbiddenPage title={t('workpapers.accessTitle')} message={t('workpapers.accessMessage')} />;
    }

    return <WorkpaperDetailClient tenantSlug={tenantSlug} workpaperId={workpaperId} />;
}
