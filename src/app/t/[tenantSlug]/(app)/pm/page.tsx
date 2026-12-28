import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { mayReadGoals } from '@/app-layer/policies/pm/goal';
import { mayViewWorkload } from '@/app-layer/policies/pm/workload';
import { confirmPmAccess } from '@/app-layer/usecases/pm/access';
import { readFirstSteps } from '@/app-layer/usecases/pm/first-steps';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { MyWorkView } from '@/components/pm/work-items/MyWorkView';
import { feedbackFormUrl } from '@/lib/pm/feedback-form';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';
import { PmHome } from './PmHome';

export const dynamic = 'force-dynamic';

/**
 * The PM module's home (Islestone; module map, F1 and A3d). It asks the
 * module's own key (`pm.view`) as the access route does. A reader of work
 * items lands on My Work, with the workspace's first steps above it until they
 * are past them (8.2); anyone else sees the module's name.
 */
export default async function PmHomePage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    await confirmPmAccess(ctx);
    if (!holdsPmKey(ctx, 'pm_work_items', 'view')) return <PmHome feedbackHref={feedbackFormUrl()} />;
    const [config, firstSteps] = await Promise.all([getPmWorkItemViewConfig(ctx), readFirstSteps(ctx)]);
    const settingsHref = holdsPmKey(ctx, 'pm_admin', 'view') ? `/t/${tenantSlug}/admin/pm` : undefined;
    const t = await getTranslations('modules.pm');
    return (
        <WorkConfigProvider config={config} affordances={workItemAffordances(ctx)} live>
            <MyWorkView
                userId={ctx.userId}
                title={t('home.title')}
                description={t('workItems.myWork.description')}
                serverFilters={serverFiltersOf(await searchParams)}
                showWorkload={mayViewWorkload(ctx)}
                feedbackHref={feedbackFormUrl()}
                settingsHref={settingsHref}
                firstSteps={firstSteps}
                teamsHref={settingsHref && `${settingsHref}/teams`}
                offerInitiative={firstSteps !== null && mayReadGoals(ctx)}
            />
        </WorkConfigProvider>
    );
}
