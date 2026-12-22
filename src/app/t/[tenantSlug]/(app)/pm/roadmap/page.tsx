import { RoadmapPageView } from '@/components/pm/goals/RoadmapPageView';
import { roadmapPageContext } from '@/lib/pm/server/goal-pages.server';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Roadmap (Islestone module A16e; Islestone's `/roadmap`, its
 * owner decisions 216, 217 and 222): initiatives and their projects over time,
 * read-only, each bar opening the item timeline. The Roadmap entry's landing
 * page. A reader without `pm_goals.view` or `pm_projects.view` gets a 404.
 */
export default async function PmRoadmapPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const { options } = await roadmapPageContext(tenantSlug);
    return <RoadmapPageView options={options} serverFilters={serverFiltersOf(await searchParams)} />;
}
