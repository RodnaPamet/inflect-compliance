import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { mayImportDatasets } from '@/app-layer/policies/audit-dataset.policies';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { RequestDetailClient } from './RequestDetailClient';

export const dynamic = 'force-dynamic';

/**
 * ONE EVIDENCE REQUEST (#6039) — Server Component.
 *
 * Thin: the data has one path, `GET /api/t/:slug/audits/evidence-requests/:id`,
 * behind `audits.view`, the same key this page asks. A draft the caller may
 * not see answers 404 there, and the page says so.
 */
export default async function EvidenceRequestPage({
    params,
}: {
    params: Promise<{ tenantSlug: string; requestId: string }>;
}) {
    const { tenantSlug, requestId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });

    if (!ctx.appPermissions.audits.view) {
        const t = await getTranslations('audits');
        return (
            <ForbiddenPage
                title={t('evidenceRequests.accessTitle')}
                message={t('evidenceRequests.accessMessage')}
            />
        );
    }

    return <RequestDetailClient tenantSlug={tenantSlug} requestId={requestId} mayImportData={mayImportDatasets(ctx)} />;
}
