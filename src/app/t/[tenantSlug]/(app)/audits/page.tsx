import { getTenantCtx } from '@/app-layer/context';
import { listAudits } from '@/app-layer/usecases/audit';
import { tenantHasNis2 } from '@/app-layer/usecases/nis2-gap-lifecycle';
import { AuditsClient } from './AuditsClient';
import { AUDIT_FILTER_KEYS } from './filter-defs';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { ForbiddenPage } from '@/components/ForbiddenPage';

export const dynamic = 'force-dynamic';

// SSR fetch is capped at SSR_PAGE_LIMIT rows so the initial HTML
// payload + DB query stay bounded as tenants accumulate audits.
// The SWR client immediately fetches the capped list in the background
// and swaps it in transparently. Mirrors the PR #146 / #149 pattern.
const SSR_PAGE_LIMIT = 100;

/**
 * Internal Audit — Server Component wrapper.
 *
 * Reads the audit list and hands it to the client list page. Filtering is
 * client-side over the whole list, so `?cycleId=` (the cycle page's "View in
 * the hub" link), `?status=` and `?frameworkKey=` only seed the filter
 * state; the read is the same either way.
 */
export default async function AuditsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const initialFilters: Record<string, string> = {};
    for (const key of [...AUDIT_FILTER_KEYS, 'q']) {
        const v = sp[key];
        if (typeof v === 'string' && v) initialFilters[key] = v;
    }

    const ctx = await getTenantCtx({ tenantSlug });
    if (!ctx.appPermissions.audits.view) {
        return <ForbiddenPage />;
    }
    // hasNis2 gates the "NIS2 Gap Assessment" entry — installed = the tenant
    // has run the NIS2 gap self-assessment or has NIS2-mapped controls.
    const [audits, hasNis2] = await Promise.all([
        listAudits(ctx, { take: SSR_PAGE_LIMIT }),
        tenantHasNis2(ctx),
    ]);

    return (
        <AuditsClient
            initialAudits={JSON.parse(JSON.stringify(audits))}
            initialFilters={initialFilters}
            tenantSlug={tenantSlug}
            hasNis2={hasNis2}
            canWrite={ctx.permissions.canWrite}
            mayDoFieldwork={mayDoAuditFieldwork(ctx)}
            mayRaiseFindings={ctx.appPermissions.findings.create && mayDoAuditFieldwork(ctx)}
        />
    );
}
