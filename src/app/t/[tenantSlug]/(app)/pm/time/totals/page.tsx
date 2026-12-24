import { TimeTotalsView } from '@/components/pm/time/TimeTotalsView';
import { timeTotalsPageContext } from '@/lib/pm/server/time-pages.server';

export const dynamic = 'force-dynamic';

/**
 * Time totals: finished time over a window of dates, added up by project,
 * person, item or week, with amounts only for a person who may see rates
 * (Islestone module A20c; Islestone's `/time/totals`, sub-phase 3.4d).
 */
export default async function PmTimeTotalsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { affordances, today, projects } = await timeTotalsPageContext(tenantSlug);
    return <TimeTotalsView affordances={affordances} today={today} projects={projects} back={{ smart: true }} />;
}
