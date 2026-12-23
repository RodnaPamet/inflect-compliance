import { getTenantCtx } from '@/app-layer/context';
import { listFrameworks, computeCoverage, summariseInheritedReach } from '@/app-layer/usecases/framework';
import { countNewTenantFrameworkDeltas } from '@/app-layer/usecases/framework-delta';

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
    // the crosswalks. A failure hides the hint, never the list. It hides the
    // cut notice too: with no counts on the page there is no figure the notice
    // could qualify, and "not cut" is then a statement about nothing shown —
    // never a claim that the hints are complete.
    const inherited = await summariseInheritedReach(ctx, coverages).catch(() => ({
        reach: {},
        truncated: false,
        truncatedBy: [],
    }));

    return (
        <FrameworksClient
            frameworks={frameworks}
            coverages={coverages}
            coverageErrors={coverageErrors}
            inheritedReach={inherited.reach}
            inheritedTruncated={inherited.truncated}
            inheritedTruncatedBy={inherited.truncatedBy}
            tenantSlug={tenantSlug}
            // The key the install API checks — see FrameworksClient.
            canInstall={ctx.appPermissions.frameworks.install}
            newUpdates={newUpdates}
        />
    );
}
