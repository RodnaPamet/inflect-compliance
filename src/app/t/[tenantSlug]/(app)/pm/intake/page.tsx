import { getTranslations } from 'next-intl/server';

import { IntakeView } from '@/components/pm/intake/IntakeView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { intakePageContext } from '@/lib/pm/server/intake-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Intake (Islestone module A8; Islestone's `/intake`): the
 * requests of every visible project, triaged here. Readers hold
 * `pm_intake.view`; the actions offered are `intakeAffordances`, asked on the
 * server.
 */
export default async function PmIntakePage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { config, workItemAffordances, affordances, suggestion } = await intakePageContext(tenantSlug);
    const t = await getTranslations('modules.pm.nav');
    return (
        <WorkConfigProvider config={config} affordances={workItemAffordances}>
            <IntakeView title={t('intake')} affordances={affordances} suggestion={suggestion} />
        </WorkConfigProvider>
    );
}
