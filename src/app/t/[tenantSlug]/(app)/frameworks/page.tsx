import { getTenantCtx } from '@/app-layer/context';
import { listFrameworks, computeCoverage, summariseInheritedReach } from '@/app-layer/usecases/framework';
import { countNewTenantFrameworkDeltas } from '@/app-layer/usecases/framework-delta';
import { logger } from '@/lib/observability/logger';

import { FrameworksClient } from './FrameworksClient';
import { ForbiddenPage } from '@/components/ForbiddenPage';

export const dynamic = 'force-dynamic';

export default async function FrameworksPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!ctx.appPermissions.frameworks.view) {
        return <ForbiddenPage />;
    }

    const frameworks = await listFrameworks(ctx);
    // #4736 — the list links the update review while one waits. A failed
    // count hides the notice rather than the page.
    const newUpdates = await countNewTenantFrameworkDeltas(ctx).catch(() => 0);

    // Fetch coverage for each framework in parallel.
    const coverages: Record<string, Awaited<ReturnType<typeof computeCoverage>>> = {};
    // R2-P3 — track which frameworks FAILED to compute so the UI can show an
    // honest "couldn't load" instead of a fabricated 0% that reads identical
    // to a genuinely-uncovered framework.
    const coverageErrors: string[] = [];
    await Promise.all(
        frameworks.map(async (fw) => {
            try {
                coverages[fw.key] = await computeCoverage(ctx, fw.key);
            } catch {
                coverageErrors.push(fw.key);
            }
        }),
    );

    // #6030 — how many requirements the tenant's other frameworks reach through
    // the crosswalks. A failure hides the hint, never the list; it is logged,
    // and the list says some counts are missing, because a framework with no
    // hint otherwise reads as one nothing reaches.
    const inherited = await summariseInheritedReach(ctx, coverages).catch((err: unknown) => {
        logger.warn('Inherited reach not worked out for the frameworks list', {
            component: 'inherited-coverage',
            tenantId: ctx.tenantId,
            errorName: err instanceof Error ? err.name : 'unknown',
        });
        return null;
    });

    return (
        <FrameworksClient
            frameworks={frameworks}
            coverages={coverages}
            coverageErrors={coverageErrors}
            inheritedReach={inherited?.reach}
            inheritedTruncated={inherited?.truncated}
            inheritedTruncatedBy={inherited?.truncatedBy}
            inheritedFailed={inherited === null || inherited.failed.length > 0}
            tenantSlug={tenantSlug}
            // The key the install API checks — see FrameworksClient.
            canInstall={ctx.appPermissions.frameworks.install}
            newUpdates={newUpdates}
        />
    );
}
