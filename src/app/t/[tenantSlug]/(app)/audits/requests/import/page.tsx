import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { ImportRequestsClient } from './ImportRequestsClient';

export const dynamic = 'force-dynamic';

/**
 * IMPORT EVIDENCE REQUESTS (#6039, 10b) — Server Component.
 *
 * Only people doing audit fieldwork create evidence requests, so only they
 * import them: the import route asks `audits.fieldwork`, and the usecase the
 * same floor this page reads. Everyone else is told so here rather than shown
 * a form the server would refuse.
 */
export default async function ImportEvidenceRequestsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    const ctx = await getTenantCtx({ tenantSlug });

    if (!mayDoAuditFieldwork(ctx)) {
        const t = await getTranslations('audits');
        return (
            <ForbiddenPage
                title={t('evidenceRequests.import.accessTitle')}
                message={t('evidenceRequests.import.accessMessage')}
            />
        );
    }

    const audit = typeof sp.audit === 'string' ? sp.audit : undefined;
    return <ImportRequestsClient tenantSlug={tenantSlug} initialAuditId={audit} />;
}
