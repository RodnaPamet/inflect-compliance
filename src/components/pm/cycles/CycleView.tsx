'use client';

/**
 * One PM cycle's page (Islestone module A6c; Islestone's
 * `components/cycles/CycleView.tsx`, same licensor): its scope, started and
 * completed items, the burn-up (in items, or in the team's estimate unit,
 * A19b), the forecast of its open items until it is completed (A23c), and its work items in the shared list and board (`WorkItemsView` scoped to the
 * cycle, so writes flow through the one cache and an item whose cycle changes
 * leaves or joins this list). A viewer the server offers `manageCycles` may
 * rename the cycle or move its dates, and delete it while it is upcoming.
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { ForecastSection } from '@/components/pm/analytics/forecast';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import { Button } from '@/components/ui/button';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { BurnUpMeasureName, CycleAffordances, CycleData, SavedViewAffordances } from '@/lib/pm/work-items/types';

import { BurnUpChart } from './BurnUpChart';
import { CycleFormDialog } from './CycleDialogs';
import { cycleTitle } from './CyclesView';
import { useBurnUp, useCycle, useCycleWrites } from './use-cycles';

function Stat({ label, value }: { label: string; value: string | number }) {
    return (
        <div>
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums text-content-emphasis">{value}</dd>
        </div>
    );
}

function CycleSummary({ cycle, affordances, forecast }: { cycle: CycleData; affordances: CycleAffordances; forecast: boolean }) {
    const tSummary = useTranslations('modules.pm.cycles');
    const router = useRouter();
    const tenantHref = useTenantHref();
    // What the burn-up counts (A19b): items, or the team's estimate unit; the server says which it offers.
    const [measure, setMeasure] = useState<BurnUpMeasureName>('items');
    const burnUp = useBurnUp(cycle.id, measure);
    const writes = useCycleWrites();
    const [editing, setEditing] = useState(false);
    const done = cycle.counts.scope === 0 ? 0 : Math.round((cycle.counts.completed / cycle.counts.scope) * 100);
    const canEdit = affordances.manageCycles && cycle.status !== 'completed';

    return (
        <div className="space-y-default" data-testid="pm-cycle-summary">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <dl className="grid grid-cols-2 gap-default sm:flex" aria-label={tSummary('stats.label')}>
                    <Stat label={tSummary('stats.scope')} value={cycle.counts.scope} />
                    <Stat label={tSummary('stats.started')} value={cycle.counts.started} />
                    <Stat label={tSummary('stats.completed')} value={cycle.counts.completed} />
                    <Stat label={tSummary('stats.percent')} value={`${done}%`} />
                    <Stat label={tSummary('stats.daysLeft')} value={cycle.daysLeft} />
                </dl>
                {canEdit && (
                    <div className="flex items-center gap-tight">
                        <Button variant="secondary" text={tSummary('edit')} onClick={() => setEditing(true)} />
                        {cycle.status === 'upcoming' && (
                            <Button
                                variant="ghost"
                                text={tSummary('delete')}
                                onClick={() => {
                                    writes.remove(cycle);
                                    router.push(tenantHref('/pm/cycles'));
                                }}
                            />
                        )}
                    </div>
                )}
            </div>
            <BurnUpChart
                points={burnUp.data?.points ?? []}
                truncated={burnUp.data?.truncated}
                loading={burnUp.isLoading}
                measure={burnUp.data?.measure ?? measure}
                selected={measure}
                measures={burnUp.data?.measures}
                onMeasure={setMeasure}
                unavailable={burnUp.error !== undefined && measure !== 'items'}
            />
            {forecast && cycle.status !== 'completed' && <ForecastSection filters={{ teamId: cycle.teamId, cycleId: cycle.id }} />}
            {canEdit && <CycleFormDialog open={editing} onOpenChange={setEditing} teamId={cycle.teamId} cycle={cycle} />}
        </div>
    );
}

export function CycleView({
    initialCycle,
    teamName,
    affordances,
    savedViews,
    forecast = false,
    back,
}: {
    initialCycle: CycleData;
    teamName: string;
    affordances: CycleAffordances;
    savedViews: SavedViewAffordances | null;
    /** The forecast of the cycle's open items (A23c; `mayViewAnalytics`, asked on the server). */
    forecast?: boolean;
    /** The page's back affordance (a cycle goes back to the Cycles page). */
    back?: { smart: true };
}) {
    const tCycle = useTranslations('modules.pm.cycles');
    const { data } = useCycle(initialCycle.id, initialCycle);
    const cycle = data ?? initialCycle;
    return (
        <WorkItemsView
            scope={{ teamId: cycle.teamId, cycleId: cycle.id }}
            title={cycleTitle(tCycle, cycle)}
            description={tCycle('subtitle', { team: teamName, start: formatDate(cycle.startsOn), end: formatDate(cycle.endsOn), status: tCycle(`status.${cycle.status}`) })}
            viewKey={`cycle:${cycle.id}`}
            back={back}
            savedViews={savedViews}
            summary={<CycleSummary cycle={cycle} affordances={affordances} forecast={forecast} />}
        />
    );
}
