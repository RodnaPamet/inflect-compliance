import { MyTimeView } from '@/components/pm/time/MyTimeView';
import { myTimePageContext } from '@/lib/pm/server/time-pages.server';

export const dynamic = 'force-dynamic';

/**
 * My time: the person's Monday-to-Sunday week as a grid of work items and days,
 * and "Add time" (Islestone module A19d; Islestone's `/time`, sub-phase 3.4b).
 */
export default async function PmMyTimePage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<{ week?: string | string[] }>;
}) {
    const { tenantSlug } = await params;
    const { week } = await searchParams;
    const { affordances, today, weekStart } = await myTimePageContext(tenantSlug, week);
    return <MyTimeView affordances={affordances} today={today} weekStart={weekStart} />;
}
