import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { WorkpapersClient } from './WorkpapersClient';

export const dynamic = 'force-dynamic';

/**
 * THE AUDITOR AGENT'S WORKPAPERS (#6034) — Server Component.
 *
 * Thin on purpose: the data has ONE path, `GET /api/t/:slug/audits/workpapers`,
 * behind a literal `requirePermission` that writes an `AUTHZ_DENIED` row on
 * refusal. The page gate is the SAME rule as the route (`audits.manage` OR
 * `audits.workpaper_view`), so it neither admits a caller the route refuses nor
 * hides the page from one it admits. AUDITOR holds the view key (owner decision
 * 2026-11-29): an auditor reads workpapers for reliance review.
 */
export default async function WorkpapersPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    const audits = ctx.appPermissions.audits;

    if (!audits.manage && !audits.workpaper_view) {
        const t = await getTranslations('audits');
        return <ForbiddenPage title={t('workpapers.accessTitle')} message={t('workpapers.accessMessage')} />;
    }

    return <WorkpapersClient tenantSlug={tenantSlug} />;
}
