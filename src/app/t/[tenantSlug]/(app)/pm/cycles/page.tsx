import { getTranslations } from 'next-intl/server';

import { CyclesView } from '@/components/pm/cycles/CyclesView';
import { cyclesPageContext } from '@/lib/pm/server/cycle-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Cycles (Islestone module A6c; Islestone's `/cycles`):
 * every team's current, upcoming and completed cycles. The writes it offers
 * (the schedule, a one-off cycle, deleting an upcoming one) are
 * `cycleAffordances`, asked on the server.
 */
export default async function PmCyclesPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { teams, cycles, affordances } = await cyclesPageContext(tenantSlug);
    const t = await getTranslations('modules.pm.nav');
    return <CyclesView title={t('cycles')} teams={teams} initialCycles={cycles} affordances={affordances} />;
}
