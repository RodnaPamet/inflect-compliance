'use client';

/**
 * A PM project's status over a period (Islestone module 7.4a; its roadmap
 * 7.4): the counts, what puts the project at risk now, and what was done,
 * added, moved out, what slipped and what is blocked, each item a link. The
 * period is the last 1, 2, 4 or 12 weeks or any two days; everything is the
 * server's answer (`GET /pm/projects/:id/status`), worked out by code.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import Link from '@/components/pm/links';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { buttonVariants } from '@/components/ui/button-variants';
import { DateRangePicker } from '@/components/ui/date-picker/date-range-picker';
import { addUtcDays, fromDateRangeValue, parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import type { DateRangeValue } from '@/components/ui/date-picker/types';
import { FormField } from '@/components/ui/form-field';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { ANALYTICS_MAX_DAYS } from '@/lib/pm/analytics/types';
import { DEFAULT_STATUS_PERIOD_WEEKS, STATUS_PERIOD_WEEKS, type ProjectStatusFacts, type ProjectStatusResponse } from '@/lib/pm/status/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

import { AddedList, BlockedList, DoneList, LeftList, SlippedList } from './StatusLists';
import { StatusSignals } from './StatusSignals';
import { useProjectStatus, type StatusDates } from './use-project-status';

/** The last `weeks` weeks, today the last day of them, as the Analytics page counts its window. */
function lastWeeks(today: string, weeks: number): StatusDates {
    return { from: toYMD(addUtcDays(parseYMD(today)!, 1 - 7 * weeks))!, to: today };
}

function PeriodControls({ today, dates, onChange }: { today: string; dates: StatusDates; onChange: (dates: StatusDates) => void }) {
    const tPeriod = useTranslations('modules.pm.projectStatus.period');
    const [tooLong, setTooLong] = useState(false);
    // The range stands for a number of weeks when it is one of theirs.
    const weeks = STATUS_PERIOD_WEEKS.find((w) => lastWeeks(today, w).from === dates.from && dates.to === today);
    const range = useMemo<DateRangeValue>(() => ({ from: parseYMD(dates.from), to: parseYMD(dates.to) }), [dates]);
    // The calendar counts in the reader's own zone.
    const last = fromDateRangeValue({ from: parseYMD(today), to: null }).from;

    const chooseRange = ({ from, to }: DateRangeValue) => {
        if (!from || !to) return;
        const long = addUtcDays(from, ANALYTICS_MAX_DAYS) <= to;
        setTooLong(long);
        if (!long) onChange({ from: toYMD(from)!, to: toYMD(to)! });
    };
    return (
        <div className="flex flex-col gap-default sm:flex-row sm:flex-wrap sm:items-end">
            <FormField label={tPeriod('label')}>
                <ToggleGroup
                    ariaLabel={tPeriod('label')}
                    options={STATUS_PERIOD_WEEKS.map((w) => ({ value: String(w), label: tPeriod('weeks', { weeks: w }) }))}
                    selected={weeks === undefined ? null : String(weeks)}
                    selectAction={(chosen) => {
                        setTooLong(false);
                        onChange(lastWeeks(today, Number(chosen)));
                    }}
                />
            </FormField>
            <FormField label={tPeriod('dates')} error={tooLong ? tPeriod('tooLong', { max: ANALYTICS_MAX_DAYS }) : undefined}>
                <DateRangePicker id="pm-status-dates" value={range} onChange={chooseRange} clearable={false} disabledDays={last && { after: last }} align="start" />
            </FormField>
        </div>
    );
}

const FIGURES = ['openNow', 'done', 'added', 'left', 'slipped', 'blocked'] as const;

function Figures({ facts }: { facts: ProjectStatusFacts }) {
    const tFigures = useTranslations('modules.pm.projectStatus.figures');
    // Without a record of due dates "0 slipped" would claim what nobody knows.
    const value = (key: (typeof FIGURES)[number]) => (key === 'openNow' ? facts.openNow : key === 'slipped' && facts.slipped.record.covers === 'NONE' ? '–' : facts[key].total);
    return (
        <dl className="grid grid-cols-2 gap-default md:grid-cols-3 xl:grid-cols-6" data-testid="pm-status-figures">
            {FIGURES.map((key) => (
                <div key={key} className="rounded-lg border border-border-subtle p-3">
                    <dt className="text-xs text-content-muted">{tFigures(key)}</dt>
                    <dd className="text-2xl font-semibold tabular-nums text-content-emphasis" data-testid={`pm-status-figure-${key}`}>
                        {value(key)}
                    </dd>
                </div>
            ))}
        </dl>
    );
}

/** Nothing open, and nothing happened in the period. */
const isQuiet = ({ openNow, done, added, left, slipped }: ProjectStatusFacts) => openNow + done.total + added.total + left.total + slipped.total + slipped.undated.total + slipped.earlier === 0;

function Answer({ facts, notForReports }: ProjectStatusResponse) {
    const tAnswer = useTranslations('modules.pm.projectStatus');
    const { from, to, asOf, timeZone } = facts.period;
    // The figures of a period that runs past today end today.
    const until = to < asOf ? to : asOf;
    return (
        <>
            <p className="text-sm text-content-muted" data-testid="pm-status-frame">
                {tAnswer('frame', { period: formatDateRange(from, until), zone: timeZone, today: formatDate(asOf) })}
            </p>
            {isQuiet(facts) ? (
                <InlineEmptyState title={tAnswer('quiet.title')} description={tAnswer('quiet.description')} />
            ) : (
                <>
                    <Figures facts={facts} />
                    <StatusSignals facts={facts} notForReports={notForReports} />
                    <section aria-labelledby="pm-status-lists" className="space-y-default">
                        <Heading level={2} id="pm-status-lists">
                            {tAnswer('listsHeading')}
                        </Heading>
                        <div className="grid grid-cols-1 items-start gap-default lg:grid-cols-2">
                            <BlockedList blocked={facts.blocked} openNow={facts.openNow} />
                            <SlippedList slipped={facts.slipped} />
                            <DoneList done={facts.done} />
                            <AddedList added={facts.added} />
                            <LeftList left={facts.left} />
                        </div>
                    </section>
                </>
            )}
        </>
    );
}

export function ProjectStatusView({ project, today, reportsPath, back }: { project: { id: string; name: string; isPrivate?: boolean; archived: boolean }; today: string; /** Its status reports (7.4b), for a reader who may read them. */ reportsPath?: string; /** The page's back affordance: its project. */ back?: { smart: true } }) {
    const t = useTranslations('modules.pm.projectStatus');
    const tReports = useTranslations('modules.pm.statusReports');
    const tenantHref = useTenantHref();
    const reports = reportsPath && (
        <Link href={tenantHref(reportsPath)} className={buttonVariants({ variant: 'secondary' })}>
            {tReports('open')}
        </Link>
    );
    const [dates, setDates] = useState<StatusDates>(() => lastWeeks(today, DEFAULT_STATUS_PERIOD_WEEKS));
    const { data, error, tooLarge } = useProjectStatus(project.id, dates);
    return (
        <DashboardLayout header={{ title: t('title'), description: <ProjectName isPrivate={project.isPrivate}>{t('description', { project: project.name })}</ProjectName>, ...(back ? { back } : {}), ...(reports ? { actions: reports } : {}) }} data-testid="pm-project-status-page">
            {project.archived && <p className="text-sm text-content-muted">{t('archived')}</p>}
            <PeriodControls today={today} dates={dates} onChange={setDates} />
            {tooLarge ? (
                <p role="status" className="text-sm text-content-muted" data-testid="pm-status-too-large">
                    {t('tooLarge', { limit: tooLarge.limit })}
                </p>
            ) : error ? (
                <p role="alert" className="text-sm text-content-error">
                    {t('failed')}
                </p>
            ) : data ? (
                <Answer {...data} />
            ) : (
                <p role="status" className="text-sm text-content-muted">
                    {t('loading')}
                </p>
            )}
        </DashboardLayout>
    );
}
