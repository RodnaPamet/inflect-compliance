import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { getMyDay } from '@/app-layer/usecases/evidence-request-my-day';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { toPlainJson } from '@/lib/server/to-plain-json';
import { RequestsClient } from './RequestsClient';
import { REQUEST_FILTER_KEYS, SHARED_REQUEST_FILTER_KEYS } from './filter-defs';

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

    const fieldwork = mayDoAuditFieldwork(ctx);
    // My Day (4Ud): the viewer's own requests that are late or due within a
    // week, in their own day. Read here so the panel needs no route of its own.
    // The audit edition's only (decision 168); the list renders without it.
    const auditEdition = (await readTenantEdition({ tenantId: ctx.tenantId })) === 'AUDIT';
    const myDay = auditEdition ? toPlainJson(await getMyDay(ctx)) : undefined;
    // Only a filter this list reads counts: one it ignores narrows nothing.
    const namesAFilter = (auditEdition ? REQUEST_FILTER_KEYS : SHARED_REQUEST_FILTER_KEYS).some((k) => sp[k] !== undefined);
    return (
        <RequestsClient
            tenantSlug={tenantSlug}
            startOnMine={!fieldwork && !namesAFilter}
            mayImport={fieldwork}
            myDay={myDay}
        />
    );
}
