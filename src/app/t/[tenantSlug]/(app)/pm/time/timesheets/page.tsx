import { TimesheetsView } from '@/components/pm/time/TimesheetsView';
import { timesheetsPageContext } from '@/lib/pm/server/time-pages.server';

export const dynamic = 'force-dynamic';

/**
 * Timesheets: the weeks waiting for a decision and those decided, for whoever
 * approves weeks (Islestone module A20c; Islestone's `/time/timesheets`,
 * sub-phase 3.4c).
 */
export default async function PmTimesheetsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { affordances } = await timesheetsPageContext(tenantSlug);
    return <TimesheetsView affordances={affordances} back={{ smart: true }} />;
}
