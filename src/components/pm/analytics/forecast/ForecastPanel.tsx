'use client';

/**
 * A forecast, shown (Islestone module A23c; Islestone's
 * `components/analytics/forecast/ForecastPanel.tsx`, sub-phase 3.6c, same
 * licensor; its owner decisions 318 to 325): the dates by which a scope's
 * open items are 50, 85 and 95 percent likely to be done (never one date,
 * never "confidence", its ADR 0006), the chance by its due date, what it is
 * based on and what it assumes, the caution under 50 completions, or the
 * refusal's sentence with its counts and no date. In detail (the sheet): the
 * history, share and basis a person may change, the distribution and the
 * "Chance finished by" curve each with its table, and "How this was computed"
 * with the seed and the scope's own record.
 *
 * Every figure is the server's (`GET /pm/analytics/forecast`); the panel
 * computes no date.
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useId, useMemo } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { chancePercent, LIKELY } from '@/lib/pm/analytics/chance';
import type { ForecastLikelyDate, ForecastResponse } from '@/lib/pm/analytics/types';

import { useForecast, type ForecastChoices } from './use-forecast';

const ForecastCharts = dynamic(() => import('./ForecastCharts').then((m) => m.ForecastCharts), { ssr: false });

const WEEKS = [4, 8, 12, 26] as const;
const SHARES = [100, 75, 50, 25] as const;

function LikelyDates({ likely, compact }: { likely: NonNullable<ForecastResponse['likely']>; compact: boolean }) {
    const tDates = useTranslations('modules.pm.analytics.forecast.likely');
    const text = (d: ForecastLikelyDate) => (d.beyond ? tDates('later', { date: formatDate(d.date) }) : formatDate(d.date));
    return (
        <dl className={compact ? 'flex flex-wrap items-baseline gap-x-default gap-y-tight text-sm' : 'grid grid-cols-1 gap-default sm:grid-cols-3'} aria-label={tDates('label')} data-testid="pm-forecast-dates">
            {LIKELY.map((p) => (
                <div key={p} className={compact ? 'flex items-baseline gap-1' : undefined}>
                    <dt className="text-xs text-content-muted">{tDates(p)}</dt>
                    <dd className={`font-semibold tabular-nums text-content-emphasis ${compact ? '' : 'text-lg'}`} data-testid={`pm-forecast-${p}`}>
                        {text(likely[p])}
                    </dd>
                </div>
            ))}
        </dl>
    );
}

/** The sentences a forecast carries: due date, basis, assumptions, caution, set-aside filters. */
function Sentences({ f }: { f: ForecastResponse }) {
    const tText = useTranslations('modules.pm.analytics.forecast');
    const history = { completions: f.history.completions, weeks: f.history.weeks };
    const basis =
        f.basedOn.kind === 'team'
            ? tText('basedOn.team', { team: f.basedOn.team?.name ?? '', ...history })
            : f.basedOn.kind === 'workspace'
              ? tText('basedOn.workspace', history)
              : tText('basedOn.projects', { names: f.basedOn.projects.map((p) => p.name).join(', '), ...history });
    return (
        <div className="space-y-tight text-sm" data-testid="pm-forecast-sentences">
            {f.due && !f.refused && (
                <p className="font-medium text-content-emphasis" data-testid="pm-forecast-due">
                    {f.due.passed || f.due.finished === null
                        ? tText('duePassed', { date: formatDate(f.due.date) })
                        : tText('due', { percent: chancePercent(f.due.finished, f.trials), date: formatDate(f.due.date) })}
                </p>
            )}
            <p className="text-content-muted">
                {f.remaining === 0 ? tText('noneRemaining') : tText('remaining', { count: f.remaining })} {basis}
            </p>
            {!f.refused && <p className="text-content-muted">{f.share === 100 ? tText('assumesAll') : tText('assumes', { share: f.share })}</p>}
            {f.cautions.includes('FEW_COMPLETIONS') && (
                <p className="text-content-warning" role="note">
                    {tText('caution')}
                </p>
            )}
            {f.setAside.length > 0 && <p className="text-xs text-content-muted">{tText('setAside', { filters: f.setAside.map((k) => tText(`setAsideNames.${k}`)).join(', ') })}</p>}
        </div>
    );
}

function Refusal({ refused: r }: { refused: NonNullable<ForecastResponse['refused']> }) {
    const tRefused = useTranslations('modules.pm.analytics.forecast.refused');
    const text =
        r.reason === 'TOO_FEW_COMPLETIONS'
            ? tRefused('TOO_FEW_COMPLETIONS', { completions: r.completions, weeks: r.weeks, needed: r.needed })
            : r.reason === 'TOO_FEW_WORKING_DAYS'
              ? tRefused('TOO_FEW_WORKING_DAYS', { workingDays: r.workingDays, needed: r.needed })
              : r.reason === 'BEYOND_TWO_YEARS'
                ? tRefused('BEYOND_TWO_YEARS', { completions: r.completions, weeks: r.weeks })
                : tRefused(r.reason);
    return (
        <p role="status" className="text-sm font-medium text-content-emphasis" data-testid="pm-forecast-refused">
            {text}
        </p>
    );
}

function Controls({ f, choices, onChoices }: { f: ForecastResponse; choices: ForecastChoices; onChoices: (next: ForecastChoices) => void }) {
    const tControls = useTranslations('modules.pm.analytics.forecast.controls');
    const basisOptions = [
        { value: 'projects', label: tControls('projects') },
        ...(f.offered.team ? [{ value: 'team', label: tControls('team', { team: f.offered.team.name }) }] : []),
        { value: 'workspace', label: tControls('workspace') },
    ];
    const projectOptions = useMemo<ComboboxOption[]>(() => f.offered.projects.map((p) => ({ value: p.id, label: p.name })), [f.offered.projects]);
    const subset = choices.historyProjectIds ?? [];
    const chosen = subset.length > 0 ? projectOptions.filter((o) => subset.includes(o.value)) : projectOptions;
    return (
        <div className="flex flex-wrap items-center gap-default" data-testid="pm-forecast-controls">
            <ToggleGroup
                ariaLabel={tControls('window')}
                options={WEEKS.map((w) => ({ value: String(w), label: tControls('weeks', { weeks: w }) }))}
                selected={String(f.history.weeks)}
                selectAction={(v) => onChoices({ ...choices, historyWeeks: Number(v) as ForecastChoices['historyWeeks'] })}
            />
            <ToggleGroup
                ariaLabel={tControls('share')}
                options={SHARES.map((s) => ({ value: String(s), label: tControls('sharePercent', { share: s }) }))}
                selected={String(f.share)}
                selectAction={(v) => onChoices({ ...choices, share: Number(v) as ForecastChoices['share'] })}
            />
            <ToggleGroup
                ariaLabel={tControls('basedOn')}
                options={basisOptions}
                selected={f.basedOn.kind}
                selectAction={(v) => onChoices({ ...choices, basedOn: v as ForecastChoices['basedOn'], historyProjectIds: undefined })}
            />
            {f.basedOn.kind === 'projects' && projectOptions.length > 1 && (
                <Combobox
                    multiple
                    selected={chosen}
                    setSelected={(opts) => {
                        // Never none: an empty choice is the whole set again.
                        const ids = opts.map((o) => o.value);
                        onChoices({ ...choices, basedOn: 'projects', historyProjectIds: ids.length === projectOptions.length ? undefined : ids });
                    }}
                    options={projectOptions}
                    caret
                    placeholder={tControls('chooseProjects')}
                    buttonProps={{ 'aria-label': tControls('chooseProjects') }}
                />
            )}
        </div>
    );
}

function HowComputed({ f }: { f: ForecastResponse }) {
    const tHow = useTranslations('modules.pm.analytics.forecast.how');
    const id = useId();
    const r = f.record;
    const record =
        r.status === 'SHOWN'
            ? tHow('record.SHOWN', { scorable: r.p85.scorable, held: r.p85.held, size: r.size, p50Held: r.p50.held, p50: r.p50.scorable, p95Held: r.p95.held, p95: r.p95.scorable })
            : r.status === 'TOO_LARGE'
              ? tHow('record.TOO_LARGE', { limit: r.limit })
              : r.status === 'NOT_ASKED'
                ? null
                : tHow(`record.${r.status}`);
    return (
        <section aria-labelledby={`${id}-how`} className="space-y-tight text-sm text-content-muted" data-testid="pm-forecast-how">
            <Heading level={3} as="h2" id={`${id}-how`}>
                {tHow('title')}
            </Heading>
            <p>{tHow('method')}</p>
            <p>
                {f.history.from && f.history.to
                    ? tHow('window', {
                          from: formatDate(f.history.from),
                          to: formatDate(f.history.to),
                          workingDays: f.history.workingDays,
                          completions: f.history.completions,
                          zone: f.timeZone,
                      })
                    : tHow('windowEmpty')}
            </p>
            {/* The seed is a name, not a quantity: written as it is sent. */}
            <p data-testid="pm-forecast-seed">{tHow('trials', { trials: f.trials, seed: String(f.seed) })}</p>
            {record !== null && <p data-testid="pm-forecast-record">{record}</p>}
        </section>
    );
}

export interface ForecastPanelProps {
    filters: WorkItemListFilters;
    choices: ForecastChoices;
    onChoices: (next: ForecastChoices) => void;
    /** The sheet's view: the controls, the charts and how it was computed. */
    detailed?: boolean;
    /** One line (a project's page, where the board needs the height): the dates or the refusal, the rest in the sheet. */
    compact?: boolean;
    /** Read with how earlier forecasts held, which only the sheet's view tells. */
    record?: boolean;
}

export function ForecastPanel({ filters, choices, onChoices, detailed = false, compact = false, record = detailed }: ForecastPanelProps) {
    const t = useTranslations('modules.pm.analytics.forecast');
    const read = useForecast(filters, choices, { record });
    const f = read.data;
    if (read.tooLarge) {
        return (
            <p role="status" className="text-sm text-content-muted" data-testid="pm-forecast-too-large">
                {t('tooLarge', { limit: read.tooLarge.limit })}
            </p>
        );
    }
    if (read.error) {
        return (
            <p role="alert" className="text-sm text-content-error">
                {t('failed')}
            </p>
        );
    }
    if (!f) return <p className="text-sm text-content-muted">{t('loading')}</p>;
    const answer = f.refused ? <Refusal refused={f.refused} /> : f.likely && <LikelyDates likely={f.likely} compact={compact && !detailed} />;
    if (compact && !detailed) {
        return (
            <div className="flex flex-wrap items-baseline gap-x-default gap-y-tight" data-testid="pm-forecast-panel">
                {answer}
                {!f.refused && f.due && !f.due.passed && f.due.finished !== null && (
                    <span className="text-sm text-content-muted" data-testid="pm-forecast-due">
                        {t('due', { percent: chancePercent(f.due.finished, f.trials), date: formatDate(f.due.date) })}
                    </span>
                )}
            </div>
        );
    }
    return (
        <div className="space-y-default" data-testid={detailed ? 'pm-forecast-detail' : 'pm-forecast-panel'}>
            {detailed && <Controls f={f} choices={choices} onChoices={onChoices} />}
            {answer}
            <Sentences f={f} />
            {detailed && !f.refused && <ForecastCharts f={f} />}
            {detailed && <HowComputed f={f} />}
        </div>
    );
}
