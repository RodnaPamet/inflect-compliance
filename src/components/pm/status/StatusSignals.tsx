'use client';

/**
 * What puts a project at risk now, each sign with the figures it was judged by
 * (Islestone module 7.4a). A sign that cannot be judged says why instead of
 * reading as "no risk". Who is over capacity is a card of its own, for a
 * reader who may see workload, and says that it goes into no report.
 */
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';

import { useHoursText } from '@/components/pm/workload/use-hours-text';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import { STATUS_CYCLE_TIME_WEEKS, type ProjectStatusFacts, type StatusNotForReports } from '@/lib/pm/status/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { ItemLine, ItemLink, Lines } from './StatusParts';

type Reading = 'raised' | 'clear' | 'unknown';
const BADGE = { raised: 'warning', clear: 'success', unknown: 'neutral' } as const;

function Signal({ title, reading, says, testId, children }: { title: string; reading: Reading; says: ReactNode; testId: string; children?: ReactNode }) {
    const tState = useTranslations('modules.pm.projectStatus.signals.state');
    const id = useId();
    return (
        <section aria-labelledby={id} className="space-y-tight rounded-lg border border-border-subtle p-4" data-testid={testId} data-reading={reading}>
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={3} id={id}>
                    {title}
                </Heading>
                <StatusBadge variant={BADGE[reading]} tone="solid" size="sm">
                    {tState(reading)}
                </StatusBadge>
            </div>
            <p className="text-sm text-content-default">{says}</p>
            {children}
        </section>
    );
}

const readingOf = (raised: boolean, known: boolean): Reading => (raised ? 'raised' : known ? 'clear' : 'unknown');

function LongStarted({ signal }: { signal: ProjectStatusFacts['signals']['longStarted'] }) {
    const tLong = useTranslations('modules.pm.projectStatus.signals.longStarted');
    const { limit, history } = signal;
    const reading = readingOf(signal.raised, limit !== null);
    const figures = { limit: limit ?? 0, measured: history.measured, needed: history.needed, weeks: STATUS_CYCLE_TIME_WEEKS };
    return (
        <Signal title={tLong('title')} reading={reading} says={tLong(reading, figures)} testId="pm-status-signal-long-started">
            <Lines list={signal.items} label={tLong('title')}>
                {(i) => <ItemLine key={i.workItemId} item={i} note={tLong('started', { date: formatDate(i.startedOn), days: i.age })} />}
            </Lines>
        </Signal>
    );
}

function CriticalBlockers({ signal }: { signal: ProjectStatusFacts['signals']['criticalBlockers'] }) {
    const tPath = useTranslations('modules.pm.projectStatus.signals.criticalBlockers');
    const known = signal.schedule === 'KNOWN';
    return (
        <Signal
            title={tPath('title')}
            reading={readingOf(signal.raised, known)}
            says={known ? tPath(signal.raised ? 'raised' : 'clear') : tPath(`unknown.${signal.schedule}`)}
            testId="pm-status-signal-critical-blockers"
        >
            <Lines list={signal.items} label={tPath('title')}>
                {(i) => (
                    <ItemLine key={i.workItemId} item={i} note={i.lateDays > 0 ? tPath('late', { days: i.lateDays }) : undefined}>
                        <div className="text-xs text-content-muted">
                            <p>{tPath('holdsUp')}</p>
                            <ul className="space-y-tight pl-4" aria-label={tPath('holdsUpNamed', { key: i.key })}>
                                {i.holdsUp.map((h) => (
                                    <li key={h.workItemId}>
                                        <ItemLink item={h} />
                                    </li>
                                ))}
                            </ul>
                            {i.moreHeldUp > 0 && <p>{tPath('moreHeldUp', { count: i.moreHeldUp })}</p>}
                        </div>
                    </ItemLine>
                )}
            </Lines>
        </Signal>
    );
}

function ScopeGrowth({ signal }: { signal: ProjectStatusFacts['signals']['scopeGrowth'] }) {
    const tScope = useTranslations('modules.pm.projectStatus.signals.scopeGrowth');
    const { raised, added, done, left } = signal;
    return <Signal title={tScope('title')} reading={readingOf(raised, true)} says={tScope(raised ? 'raised' : 'clear', { added, done, left })} testId="pm-status-signal-scope-growth" />;
}

function OverCapacity({ projectId, workload: { known, overCapacity } }: { projectId: string; workload: StatusNotForReports }) {
    const tOver = useTranslations('modules.pm.projectStatus.signals.overCapacity');
    const tenantHref = useTenantHref();
    const hours = useHoursText();
    const reading = readingOf(overCapacity.total > 0, known);
    return (
        <Signal title={tOver('title')} reading={reading} says={tOver(reading, { count: overCapacity.total })} testId="pm-status-signal-over-capacity">
            {overCapacity.items.length > 0 && (
                <ul aria-label={tOver('title')}>
                    {overCapacity.items.map((p) => (
                        <li key={p.userId} className="border-t border-border-subtle py-2 text-sm first:border-t-0">
                            <p className="wrap-anywhere">{p.name?.trim() || tOver('unnamed')}</p>
                            <ul className="flex flex-wrap gap-x-default text-xs text-content-muted">
                                {p.weeks.map((w) => (
                                    <li key={w.week}>{tOver('week', { date: formatDate(w.week), hours: hours(w.overMinutes) })}</li>
                                ))}
                            </ul>
                        </li>
                    ))}
                </ul>
            )}
            {overCapacity.more > 0 && <p className="text-xs text-content-muted">{tOver('morePeople', { count: overCapacity.more })}</p>}
            <TextLink href={tenantHref(`/pm/workload?${new URLSearchParams({ projectId, over: 'true' })}`)} className="text-sm">
                {tOver('open')}
            </TextLink>
            <p className="text-xs text-content-muted" data-testid="pm-status-private">
                {tOver('private')}
            </p>
        </Signal>
    );
}

export function StatusSignals({ facts, notForReports }: { facts: ProjectStatusFacts; notForReports?: StatusNotForReports }) {
    const tSignals = useTranslations('modules.pm.projectStatus.signals');
    return (
        <section aria-labelledby="pm-status-signals" className="space-y-default">
            <Heading level={2} id="pm-status-signals">
                {tSignals('title')}
            </Heading>
            <div className="grid grid-cols-1 items-start gap-default lg:grid-cols-2">
                <LongStarted signal={facts.signals.longStarted} />
                <CriticalBlockers signal={facts.signals.criticalBlockers} />
                <ScopeGrowth signal={facts.signals.scopeGrowth} />
                {notForReports && <OverCapacity projectId={facts.project.id} workload={notForReports} />}
            </div>
        </section>
    );
}
