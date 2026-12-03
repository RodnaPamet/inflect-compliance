import { cache } from 'react';
import { notFound, unstable_rethrow } from 'next/navigation';
import { getExternalAuditCtx } from '@/app-layer/context';
import { getExternalAuditOverview } from '@/app-layer/usecases/external-audit-reads';

/**
 * The External auditor's context and grant overview for one request (#6043),
 * shared by the namespace's layout and pages (`cache` reads them once).
 *
 * `getExternalAuditCtx` applies every tenant gate and refuses any other role;
 * a refusal is a 404 here. A redirect it raises (the workspace's MFA
 * challenge) is passed through.
 */
export const loadExternalAudit = cache(async (tenantSlug: string) => {
    try {
        const ctx = await getExternalAuditCtx({ tenantSlug });
        const overview = await getExternalAuditOverview(ctx);
        return { ctx, overview };
    } catch (e) {
        unstable_rethrow(e);
        notFound();
    }
});
