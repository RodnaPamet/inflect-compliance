import { getTenantCtx } from '@/app-layer/context';
import { ExternalAssessmentDetailClient } from './ExternalAssessmentDetailClient';

export const dynamic = 'force-dynamic';

/**
 * One external NIS2 gap assessment (#6287) — Server Component.
 *
 * Thin: the data has one path, `GET /api/t/:slug/audits/nis2-gap/external/:id`.
 * Uploading, removing and re-reading files take the Admin tier in the usecase;
 * `canRun` only decides whether the page offers them.
 */
export default async function ExternalAssessmentDetailPage({
    params,
}: {
    params: Promise<{ tenantSlug: string; assessmentId: string }>;
}) {
    const { tenantSlug, assessmentId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    return (
        <ExternalAssessmentDetailClient
            tenantSlug={tenantSlug}
            assessmentId={assessmentId}
            canRun={ctx.permissions.canAdmin}
        />
    );
}
