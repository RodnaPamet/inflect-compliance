import { AutomationAnalyticsView } from '@/components/pm/automations/AutomationAnalyticsView';
import { automationSubpageContext } from '@/lib/pm/server/automation-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM automations' analytics (Islestone module A35e; Islestone's
 * `/automations/analytics`, sub-phase 5.1b): how the rules did over a window.
 * Read under `pm_automations.view`, asked on the server (a 404 otherwise).
 */
export default async function PmAutomationAnalyticsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    await automationSubpageContext(tenantSlug);
    return <AutomationAnalyticsView back={{ smart: true }} />;
}
