'use client';

/**
 * THE TRENDS OF A MARGIN (Infleqt Audit 8c): the margin rate of each period, of all the sales and of
 * the product groups chosen, on the shared chart platform; and one group opened, with its figures,
 * its periods and the products listed under it. Everything drawn is what the run stored: a rate is
 * its stored margin over its stored revenue, and a period without a whole margin is a gap, never a
 * zero.
 */
import { useMemo, useState } from 'react';

import { Areas, ChartLegend, TimeSeriesChart, XAxis, YAxis, type TimeSeriesDatum } from '@/components/ui/charts';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import type { MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { marginPercent, type MarginCell, type MarginFigure, type MarginFigures, type MarginPeriod } from '@/lib/audit-inventory/margin';

import { groupParam, useMarginWords } from '../_components/margin-ui';
import { figureColumns, Products } from './MarginParts';

/** Groups on the chart at once, beside all the sales. */
export const TREND_GROUPS_MAX = 4;
/** Groups chosen when the page opens: the largest. */
const TREND_GROUPS_FIRST = 3;

/** One colour for all the sales, then one per group, each a token the line paints with and its legend dot. */
const COLOURS = [
    { className: 'text-content-brand', css: 'var(--content-brand)' },
    { className: 'text-content-info', css: 'var(--content-info)' },
    { className: 'text-content-success', css: 'var(--content-success)' },
    { className: 'text-content-warning', css: 'var(--content-warning)' },
    { className: 'text-content-emphasis', css: 'var(--content-emphasis)' },
] as const;

type Shown = MarginFigures['groups'][number];
type Rates = Record<string, number | null>;
type Point = TimeSeriesDatum<Rates>;

/** The margin rate of a figure as a number to draw, or null where it has none. */
export function rateOf(figure: Pick<MarginFigure, 'lines' | 'revenueLines' | 'costedLines' | 'revenue' | 'margin'> | undefined): number | null {
    if (!figure) return null;
    const { percent } = marginPercent(figure);
    return percent === null ? null : Number(percent);
}

/**
 * The points of a trend: one per period of the run, each with the rate of every series there. A
 * group that sold nothing in a period has no rate in it.
 */
export function trendPoints(figures: MarginFigures, groups: readonly Shown[]): Point[] {
    const cellsOf = groups.map(({ periods }) => new Map(periods.map((cell) => [cell.startOn, cell])));
    return figures.periods.map((period) => ({
        date: new Date(`${period.startOn}T00:00:00.000Z`),
        values: Object.fromEntries([['all', rateOf(period)], ...groups.map((_, at) => [`g${at}`, rateOf(cellsOf[at]!.get(period.startOn))])]),
    }));
}

/** A period's short name, for the axis. */
function shortPeriod(date: Date, period: MarginPeriod, locale: string): string {
    const [year, month] = [date.getUTCFullYear(), date.getUTCMonth() + 1];
    if (period === 'YEAR') return String(year);
    if (period === 'QUARTER') return `Q${Math.ceil(month / 3)} ${String(year).slice(2)}`;
    return new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(date);
}

const keyOf = (group: string | null) => groupParam(group);

/** The chart itself: a line for each series, and what it says in words for whoever cannot see it. */
function RateChart({ run, groups, id, said }: { run: MarginRunView; groups: readonly Shown[]; id: string; said: string }) {
    const words = useMarginWords();
    const { t } = words;
    const points = useMemo(() => trendPoints(run.figures, groups), [run.figures, groups]);
    const names = useMemo(() => [t('trends.all'), ...groups.map(({ group }) => words.group(group))], [t, words, groups]);
    const series = useMemo(
        () =>
            names.map((_, at) => ({
                id: at === 0 ? 'all' : `g${at - 1}`,
                isActive: true,
                valueAccessor: (d: Point) => d.values[at === 0 ? 'all' : `g${at - 1}`] ?? null,
                colorClassName: COLOURS[at]!.className,
            })),
        [names],
    );
    const byStart = useMemo(() => new Map(run.figures.periods.map((period) => [period.startOn, period])), [run.figures.periods]);
    const cellsOf = useMemo(() => groups.map(({ periods }) => new Map(periods.map((cell) => [cell.startOn, cell]))), [groups]);
    if (run.figures.periods.length < 2)
        return (
            <InlineNotice variant="info" id={`${id}-one-period`}>
                {t('trends.onePeriod')}
            </InlineNotice>
        );
    return (
        <div className="space-y-compact">
            <ChartLegend variant="series" series={names.map((name, at) => ({ name, color: COLOURS[at]!.css }))} />
            <div className="relative h-64 w-full" id={id} data-testid={id}>
                <TimeSeriesChart
                    ariaLabel={said}
                    data={points}
                    series={series}
                    type="area"
                    tooltipContent={(d) => {
                        const startOn = d.date.toISOString().slice(0, 10);
                        const period = byStart.get(startOn);
                        const figureOf = (at: number): MarginFigure | MarginCell | undefined => (at === 0 ? period : cellsOf[at - 1]!.get(startOn));
                        return (
                            <div className="space-y-0.5 text-xs">
                                <p className="font-medium text-content-emphasis">{words.periodName(startOn, run.parameters.period)}</p>
                                {period?.partial && <p className="text-content-muted">{t('run.partial')}</p>}
                                {names.map((name, at) => {
                                    const figure = figureOf(at);
                                    return (
                                        <p key={name} className="tabular-nums">
                                            {name}: {figure ? words.percent(figure) : t('trends.noSales')}
                                        </p>
                                    );
                                })}
                            </div>
                        );
                    }}
                >
                    <YAxis showGridLines tickFormat={(value) => `${value}%`} />
                    <Areas showLatestValueCircle={false} />
                    <XAxis tickFormat={(date) => shortPeriod(date, run.parameters.period, words.locale)} />
                </TimeSeriesChart>
            </div>
        </div>
    );
}

/** The margin rate by period of all the sales and of up to four groups, chosen by the auditor. */
export function MarginTrends({ run }: { run: MarginRunView }) {
    const words = useMarginWords();
    const { t } = words;
    const shown = run.figures.groups;
    const options = useMemo<ComboboxOption[]>(() => shown.map(({ group }) => ({ value: keyOf(group), label: words.group(group) })), [shown, words]);
    const [chosen, setChosen] = useState<string[]>(() => shown.slice(0, TREND_GROUPS_FIRST).map(({ group }) => keyOf(group)));
    const groups = useMemo(() => shown.filter(({ group }) => chosen.includes(keyOf(group))), [shown, chosen]);
    return (
        <section className="space-y-default" aria-labelledby="margin-trends-heading" id="margin-trends">
            <Heading level={2} id="margin-trends-heading">
                {t('trends.title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('trends.intro')}</p>
            {shown.length > 0 && (
                <FormField label={t('trends.groups')} description={t('trends.groupsHint', { max: TREND_GROUPS_MAX })}>
                    <Combobox
                        id="margin-trends-groups"
                        multiple
                        maxSelected={TREND_GROUPS_MAX}
                        options={options}
                        selected={options.filter(({ value }) => chosen.includes(value))}
                        setSelected={(next) => setChosen(next.map(({ value }) => value))}
                        placeholder={t('trends.noGroupChosen')}
                        matchTriggerWidth
                    />
                </FormField>
            )}
            <RateChart run={run} groups={groups} id="margin-trends-chart" said={t('trends.chartSaid', { count: groups.length })} />
        </section>
    );
}

/** One product group opened: its figures, the rate of each period beside all the sales, its periods, and its listed products. */
export function GroupSheet({ run, group, onClose }: { run: MarginRunView; group: string | null; onClose: () => void }) {
    const words = useMarginWords();
    const { t, cents, number } = words;
    const shown = run.figures.groups.find((one) => one.group === group);
    const name = words.group(group);
    const currency = run.list.currency;
    const periods = useMemo(() => {
        const cells = new Map((shown?.periods ?? []).map((cell) => [cell.startOn, cell]));
        return run.figures.periods.flatMap((period) => {
            const cell = cells.get(period.startOn);
            return cell ? [{ ...cell, partial: period.partial }] : [];
        });
    }, [run.figures.periods, shown]);
    const columns = useMemo(
        () =>
            createColumns<MarginCell & { partial: boolean }>([
                {
                    id: 'period',
                    header: t('run.period'),
                    accessorFn: (r) => r.startOn,
                    cell: ({ row: { original: r } }) => (
                        <span className="block">
                            {words.periodName(r.startOn, run.parameters.period)}
                            {r.partial && <span className="block text-xs text-content-muted">{t('run.partial')}</span>}
                        </span>
                    ),
                },
                ...figureColumns<MarginCell & { partial: boolean }>(words, currency),
            ]),
        [t, words, run.parameters.period, currency],
    );
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={name}>
            <Sheet.Header title={name} description={t('trends.group.description')} />
            <Sheet.Body tabIndex={0} role="region" aria-label={name}>
                {!shown ? (
                    <InlineNotice variant="info" id="margin-group-not-shown">
                        {t('trends.group.notShown')}
                    </InlineNotice>
                ) : (
                    <div className="space-y-section">
                        <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                            <ShadedRow>
                                <KPIStat
                                    label={t('run.revenue')}
                                    value={cents(shown.all.revenue, currency)}
                                    description={shown.items === undefined ? undefined : words.items(shown.items)}
                                    id="margin-group-revenue"
                                />
                            </ShadedRow>
                            <ShadedRow>
                                <KPIStat
                                    label={t('run.margin')}
                                    value={shown.all.margin === null ? '—' : cents(shown.all.margin, currency)}
                                    description={t('run.lines', { costed: number(shown.all.costedLines), lines: number(shown.all.lines) })}
                                    id="margin-group-margin"
                                />
                            </ShadedRow>
                            <ShadedRow>
                                <KPIStat label={t('run.marginPercent')} value={words.percent(shown.all)} id="margin-group-percent" />
                            </ShadedRow>
                        </div>
                        <section className="space-y-default" aria-labelledby="margin-group-trend-heading">
                            <Heading level={3} id="margin-group-trend-heading">
                                {t('trends.group.trend')}
                            </Heading>
                            <RateChart run={run} groups={[shown]} id="margin-group-chart" said={t('trends.group.chartSaid', { name })} />
                        </section>
                        <section className="space-y-default" aria-labelledby="margin-group-periods-heading">
                            <Heading level={3} id="margin-group-periods-heading">
                                {t('run.periods')}
                            </Heading>
                            <DataTable
                                data-testid="margin-group-periods-table"
                                data={periods}
                                columns={columns}
                                getRowId={(r) => r.startOn}
                                selectionEnabled={false}
                                resourceName={(plural) => t(plural ? 'run.periods' : 'run.period')}
                            />
                        </section>
                        <Products run={run} of={{ group, items: shown.items }} />
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
