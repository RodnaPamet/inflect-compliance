import { redirect } from 'next/navigation';

import { getWorkItemByKey } from '@/app-layer/usecases/pm/work-item';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkItemDetail } from '@/components/pm/work-items/WorkItemDetail';
import { orNotFound, pmWorkItemPageContext } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One PM work item's page, by its key (Islestone module A3; Islestone's
 * `/work-items/<key>`). A key the reader may not see is a 404; an old key (a
 * retired prefix, or one an item left when it moved) redirects to the
 * current one.
 */
export default async function PmWorkItemPage({ params }: { params: Promise<{ tenantSlug: string; workItemKey: string }> }) {
    const { tenantSlug, workItemKey } = await params;
    const { ctx, config, affordances } = await pmWorkItemPageContext(tenantSlug);
    const found = await orNotFound(() => getWorkItemByKey(ctx, decodeURIComponent(workItemKey)));
    if (found.redirected) redirect(`/t/${tenantSlug}/pm/work-items/${encodeURIComponent(found.canonicalKey)}`);
    return (
        <WorkConfigProvider config={config} affordances={affordances} live>
            <WorkItemDetail workItemId={found.item.id} variant="page" back={{ smart: true }} />
        </WorkConfigProvider>
    );
}
