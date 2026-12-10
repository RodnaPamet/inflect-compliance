import { getTenantCtx } from '@/app-layer/context';
import { ExternalAssessmentsClient } from './ExternalAssessmentsClient';

export const dynamic = 'force-dynamic';

/**
 * External (evidence-based) NIS2 gap assessments (#6287, epic #6286) — Server
 * Component.
 *
 * A sibling of the self-assessment at `/audits/nis2-gap`: where that one asks
 * people the gap questions, an external assessment takes a client's evidence
 * documents. Thin: the data has one path, `GET /api/t/:slug/audits/nis2-gap/external`,
 * which every member may read. Creating one and uploading into it take the
 * Admin tier (`assertCanRunNis2ExternalAssessment`); `canRun` only decides
 * whether the page offers those writes.
 */
export default async function ExternalAssessmentsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    return <ExternalAssessmentsClient tenantSlug={tenantSlug} canRun={ctx.permissions.canAdmin} />;
}
