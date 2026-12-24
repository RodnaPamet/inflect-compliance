'use client';

/**
 * The PM Cycles page (Islestone module A6c; Islestone's
 * `components/cycles/CyclesView.tsx`, same licensor): one section per team,
 * its current cycle with scope, started and completed, then its upcoming and
 * completed cycles, each linking to the cycle's page. A viewer the server
 * offers `manageCycles` gets the team's cycle schedule, "New cycle", and
 * delete on an upcoming cycle (through the undo toast). The list is the
 * server's (`GET /pm/cycles`), read again after every write.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Plus } from 'lucide-react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Heading } from '@inflect/ui/components/ui/typography';
import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { CycleAffordances, CycleData } from '@/lib/pm/work-items/types';

import { CycleFormDialog, CycleScheduleDialog } from './CycleDialogs';
import { useCycles, useCycleWrites } from './use-cycles';

export function cycleTitle(t: (key: string, values?: Record<string, string | number>) => string, c: Pick<CycleData, 'name' | 'number'>): string {
    return c.name?.trim() || t('numbered', { number: c.number });
}

function percent(done: number, scope: number): number {
    return scope === 0 ? 0 : Math.round((done / scope) * 100);
}

function CycleRow({ cycle, canDelete, onDelete }: { cycle: CycleData; canDelete: boolean; onDelete: (c: CycleData) => void }) {
    const tRow = useTranslations('modules.pm.cycles');
    const tenantHref = useTenantHref();
    const title = cycleTitle(tRow, cycle);
    return (
        <li className="flex flex-wrap items-center justify-between gap-tight border-t border-border-subtle py-2 first:border-t-0">
            <div className="min-w-0">
                <TextLink href={tenantHref(`/pm/cycles/${cycle.id}`)} className="max-w-full text-sm wrap-anywhere">
                    {title}
                </TextLink>
                <p className="text-xs text-content-muted">
                    {tRow('dates', { start: formatDate(cycle.startsOn), end: formatDate(cycle.endsOn) })} · {tRow(`status.${cycle.status}`)}
                </p>
            </div>
            <div className="flex items-center gap-tight text-xs text-content-muted">
                <span>{tRow('countsShort', { completed: cycle.counts.completed, scope: cycle.counts.scope })}</span>
                {canDelete && cycle.status === 'upcoming' && (
                    <Button variant="ghost" size="sm" text={tRow('delete')} aria-label={tRow('deleteNamed', { name: title })} onClick={() => onDelete(cycle)} />
                )}
            </div>
        </li>
    );
}

function CurrentCycle({ cycle }: { cycle: CycleData }) {
    const tCurrent = useTranslations('modules.pm.cycles');
    const tenantHref = useTenantHref();
    const done = percent(cycle.counts.completed, cycle.counts.scope);
    return (
        <div className="space-y-tight rounded-lg border border-border-subtle p-default" data-testid={`pm-current-cycle-${cycle.id}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-tight">
                <TextLink href={tenantHref(`/pm/cycles/${cycle.id}`)} className="max-w-full text-base font-semibold wrap-anywhere">
                    {cycleTitle(tCurrent, cycle)}
                </TextLink>
                <span className="text-xs text-content-muted">
                    {tCurrent('dates', { start: formatDate(cycle.startsOn), end: formatDate(cycle.endsOn) })} ·{' '}
                    {cycle.status === 'ended' ? tCurrent('status.ended') : tCurrent('daysLeft', { count: cycle.daysLeft })}
                </span>
            </div>
            <dl className="grid grid-cols-3 gap-default text-sm">
                <div>
                    <dt className="text-xs text-content-muted">{tCurrent('stats.scope')}</dt>
                    <dd className="tabular-nums text-content-emphasis">{cycle.counts.scope}</dd>
                </div>
                <div>
                    <dt className="text-xs text-content-muted">{tCurrent('stats.started')}</dt>
                    <dd className="tabular-nums text-content-emphasis">{cycle.counts.started}</dd>
                </div>
                <div>
                    <dt className="text-xs text-content-muted">{tCurrent('stats.completed')}</dt>
                    <dd className="tabular-nums text-content-emphasis">{cycle.counts.completed}</dd>
                </div>
            </dl>
            <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-bg-muted"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={done}
                aria-label={tCurrent('progressAria', { percent: done })}
            >
                <div className="h-full bg-content-success" style={{ width: `${done}%` }} />
            </div>
        </div>
    );
}

export function CyclesView({
    title,
    teams,
    initialCycles,
    affordances,
}: {
    title: string;
    teams: Array<{ id: string; name: string }>;
    initialCycles: CycleData[];
    affordances: CycleAffordances;
}) {
    const t = useTranslations('modules.pm.cycles');
    const { data } = useCycles(initialCycles);
    const writes = useCycleWrites();
    const cycles = useMemo(() => data ?? initialCycles, [data, initialCycles]);
    const [creatingFor, setCreatingFor] = useState<string | null>(null);
    const [scheduleFor, setScheduleFor] = useState<{ id: string; name: string } | null>(null);

    return (
        <DashboardLayout header={{ title, description: t('description') }} data-testid="pm-cycles-page">
            {teams.length === 0 && (
                <div className="space-y-tight">
                    <p className="text-sm text-content-emphasis">{t('noTeams')}</p>
                    <p className="text-sm text-content-muted">{t('noTeamsDescription')}</p>
                </div>
            )}
            {teams.map((team) => {
                const own = cycles.filter((c) => c.teamId === team.id);
                const current = own.filter((c) => c.status === 'current' || c.status === 'ended');
                const upcoming = own.filter((c) => c.status === 'upcoming').sort((a, b) => (a.startsOn < b.startsOn ? -1 : 1));
                const completed = own.filter((c) => c.status === 'completed');
                return (
                    <section key={team.id} aria-labelledby={`pm-cycles-team-${team.id}`} className="space-y-default">
                        <div className="flex flex-wrap items-center justify-between gap-tight">
                            <Heading level={2} id={`pm-cycles-team-${team.id}`}>
                                {team.name}
                            </Heading>
                            {affordances.manageCycles && (
                                <div className="flex items-center gap-tight">
                                    <Button
                                        variant="secondary"
                                        text={t('schedule.open')}
                                        aria-label={t('schedule.openFor', { team: team.name })}
                                        onClick={() => setScheduleFor(team)}
                                    />
                                    <Button
                                        variant="primary"
                                        icon={<Plus className="size-4" aria-hidden />}
                                        text={t('new')}
                                        aria-label={t('newFor', { team: team.name })}
                                        onClick={() => setCreatingFor(team.id)}
                                    />
                                </div>
                            )}
                        </div>
                        {current.length > 0 ? (
                            current.map((c) => <CurrentCycle key={c.id} cycle={c} />)
                        ) : (
                            <p className="text-sm text-content-muted">{t('noCurrent')}</p>
                        )}
                        {upcoming.length > 0 && (
                            <div>
                                <Heading level={3} tone="muted">
                                    {t('upcoming')}
                                </Heading>
                                <ul>
                                    {upcoming.map((c) => (
                                        <CycleRow key={c.id} cycle={c} canDelete={affordances.manageCycles} onDelete={(c) => writes.remove(c, cycles)} />
                                    ))}
                                </ul>
                            </div>
                        )}
                        {completed.length > 0 && (
                            <div>
                                <Heading level={3} tone="muted">
                                    {t('completed')}
                                </Heading>
                                <ul>
                                    {completed.map((c) => (
                                        <CycleRow key={c.id} cycle={c} canDelete={false} onDelete={writes.remove} />
                                    ))}
                                </ul>
                            </div>
                        )}
                    </section>
                );
            })}
            {affordances.manageCycles && (
                <>
                    <CycleFormDialog open={creatingFor !== null} onOpenChange={(o) => !o && setCreatingFor(null)} teamId={creatingFor ?? ''} />
                    <CycleScheduleDialog
                        open={scheduleFor !== null}
                        onOpenChange={(o) => !o && setScheduleFor(null)}
                        teamId={scheduleFor?.id ?? ''}
                        teamName={scheduleFor?.name ?? ''}
                    />
                </>
            )}
        </DashboardLayout>
    );
}
