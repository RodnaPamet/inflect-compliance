import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { RequestsClient } from './RequestsClient';
import { REQUEST_FILTER_KEYS } from './filter-defs';

export const dynamic = 'force-dynamic';

/**
 * EVIDENCE REQUESTS (#6039) — Server Component.
 *
 * Thin: the data has one path, `GET /api/t/:slug/audits/evidence-requests`,
 * behind `audits.view`, the same key this page asks.
 *
 * Someone not doing audit fieldwork, arriving with no filter in the address,
 * starts on the requests asked of them (#6039's "My requests"). The fieldwork
 * floor is read here and passed down as a boolean, so no client module reaches
 * for it.
 */
export default async function EvidenceRequestsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    const ctx = await getTenantCtx({ tenantSlug });

    if (!ctx.appPermissions.audits.view) {
        const t = await getTranslations('audits');
        return <ForbiddenPage title={t('evidenceRequests.accessTitle')} message={t('evidenceRequests.accessMessage')} />;
    }

    const namesAFilter = REQUEST_FILTER_KEYS.some((k) => sp[k] !== undefined);
    const fieldwork = mayDoAuditFieldwork(ctx);
    return <RequestsClient tenantSlug={tenantSlug} startOnMine={!fieldwork && !namesAFilter} mayImport={fieldwork} />;
}
