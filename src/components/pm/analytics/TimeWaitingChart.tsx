'use client';

/**
 * Time waiting (Islestone module A22c; Islestone's
 * `components/analytics/charts/TimeWaitingChart.tsx`, same licensor; its owner
 * decisions 76, 317, 329, 335 and 336).
 *
 *   - **The totals**, when the server gives them (a holder of
 *     `pm_analytics.people`): the share of open item time spent waiting on
 *     someone (open: Unstarted or Started), the waits that ended with their
 *     median and 85th percentile, and how many items wait now. Without them, a
 *     sentence saying other people's figures and the totals are shown to the
 *     module's Owners and Admins.
 *   - **Per person or firm** (8.4h), the rows the server gave: everyone's for a holder of
 *     `pm_analytics.people`, else the reader's own. Each a bar of the time
 *     waited in the window, split into waiting on and as a reviewer, with a
 *     table of the same figures and of what waits now. The component never
 *     asks who may see what: it draws the rows it was given.
 *
 * The bars are a small visx component on the analytics charts' scales and
 * tokens (the shared chart platform draws time series only).
 */
import { useTranslations } from 'next-intl';
import { AxisBottom } from '@visx/axis';
import { Group } from '@visx/group';
import { ParentSize } from '@visx/responsive';
import { scaleBand, scaleLinear } from '@visx/scale';
import { Bar } from '@visx/shape';

import type { WaitingPartyRow, WaitingResponse } from '@/lib/pm/analytics/types';
import { withFirm } from '@/lib/pm/firms/firm';

import type { AnalyticsRead } from './use-analytics';
import { ChartSection, FiguresTable, type SectionOverrides } from './ChartSection';

const MARGIN = { top: 4, right: 12, bottom: 24, left: 120 };
/** A person's row, tall enough for its name. */
const ROW_HEIGHT = 32;
const FIELD_CLASS = 'text-content-info';
const REVIEW_CLASS = 'text-content-warning';

/** A party's name as the page shows it: a member by name with their firm, a deactivated one marked; a firm; removed members as one row. */
export function partyName(labels: { former: string; unnamed: string; deactivated: (name: string) => string; firm: (name: string) => string }, row: WaitingPartyRow): string {
    if (row.party.kind === 'former') return labels.former;
    if (row.party.kind === 'firm') return labels.firm(row.party.name);
    const name = withFirm(row.party.name ?? labels.unnamed, row.party.firm);
    return row.party.active ? name : labels.deactivated(name);
}

function Bars({ rows, names, says, width, height }: { rows: readonly WaitingPartyRow[]; names: readonly string[]; says: readonly string[]; width: number; height: number }) {
    const innerW = Math.max(0, width - MARGIN.left - MARGIN.right);
    const innerH = Math.max(0, height - MARGIN.top - MARGIN.bottom);
    const y = scaleBand({ domain: rows.map((_, i) => i), range: [0, innerH], padding: 0.25 });
    const x = scaleLinear({ domain: [0, Math.max(1, ...rows.map((r) => r.waited))], range: [0, innerW], nice: true });
    return (
        <svg width={width} height={height}>
            <Group left={MARGIN.left} top={MARGIN.top}>
                {rows.map((r, i) => {
                    const top = y(i) ?? 0;
                    const field = Math.max(0, r.waited - r.asReviewer);
                    return (
                        <g key={i}>
                            <title>{says[i]}</title>
                            <text x={-6} y={top + y.bandwidth() / 2} textAnchor="end" dominantBaseline="middle" className="fill-content-muted text-xs">
                                {names[i]!.length > 18 ? `${names[i]!.slice(0, 17)}…` : names[i]}
                            </text>
                            <Bar x={0} y={top} width={x(field)} height={y.bandwidth()} className={FIELD_CLASS} fill="currentColor" rx={2} />
                            <Bar x={x(field)} y={top} width={x(r.asReviewer)} height={y.bandwidth()} className={REVIEW_CLASS} fill="currentColor" rx={2} />
                        </g>
                    );
                })}
                <AxisBottom top={innerH} scale={x} numTicks={Math.max(2, Math.floor(innerW / 80))} stroke="currentColor" tickStroke="currentColor" tickLabelProps={{ className: 'fill-content-muted text-xs' }} />
            </Group>
        </svg>
    );
}

export function TimeWaitingChart({ read, section }: { read: AnalyticsRead<WaitingResponse>; section?: SectionOverrides }) {
    const tWait = useTranslations('modules.pm.analytics.waiting');
    const data = read.data;
    const rows = data ? (data.people ?? (data.self ? [data.self] : [])) : [];
    const labels = { former: tWait('former'), unnamed: tWait('unnamed'), deactivated: (name: string) => tWait('deactivated', { name }), firm: (name: string) => tWait('firm', { name }) };
    const names = rows.map((r) => partyName(labels, r));
    const says = rows.map((r, i) => tWait('aria', { name: names[i]!, days: r.waited, review: r.asReviewer }));
    const totals = data?.totals;
    const summary = totals ? (
        <>
            {totals.share === null
                ? tWait('summary.shareNone')
                : tWait('summary.share', { share: Math.round(totals.share * 100), waiting: totals.itemTimeWaiting, open: totals.openItemTime })}{' '}
            {totals.ended.p50 !== null && totals.ended.p85 !== null && tWait('summary.ended', { count: totals.ended.count, p50: totals.ended.p50, p85: totals.ended.p85 })}{' '}
            {totals.waitingNow === 0 ? tWait('summary.nowNone') : tWait('summary.now', { count: totals.waitingNow })}
        </>
    ) : data ? (
        // Without the people key: one's own row, no totals (Islestone's decision 335).
        tWait('summary.ownRow')
    ) : undefined;
    const now = rows.flatMap((r, i) => r.waitingNowItems.map((w) => [names[i]!, w.key, w.title, tWait('days', { days: w.age }), w.asReviewer ? tWait('kind.review') : tWait('kind.waitingOn')] as const));
    // With the totals, nothing waited is an empty chart; one's own row alone is always shown, zeros included.
    const nothing = !!data?.totals && data.totals.items === 0 && data.totals.waitingNow === 0;
    return (
        <ChartSection
            title={tWait('title')}
            about={tWait('about')}
            testId="pm-analytics-time-waiting"
            legend={[
                { label: tWait('legend.waitingOn'), className: FIELD_CLASS },
                { label: tWait('legend.review'), className: REVIEW_CLASS },
            ]}
            summary={summary}
            loading={read.isLoading && !data}
            failed={!!read.error}
            tooLarge={read.tooLarge}
            empty={nothing}
            {...section}
            chartHeight={MARGIN.top + MARGIN.bottom + rows.length * ROW_HEIGHT}
            chart={() => (
                <div
                    className="h-full w-full"
                    role="img"
                    aria-label={says.join(' ')}
                >
                    <ParentSize>{({ width, height }) => (width > 0 && height > 0 ? <Bars rows={rows} names={names} says={says} width={width} height={height} /> : null)}</ParentSize>
                </div>
            )}
            table={() => (
                <>
                    <FiguresTable
                        caption={tWait('caption')}
                        columns={[tWait('person'), tWait('waited'), tWait('asReviewer'), tWait('items'), tWait('ended'), tWait('waitingNow')]}
                        rows={rows.map(
                            (r, i) =>
                                [
                                    names[i]!,
                                    tWait('days', { days: r.waited }),
                                    tWait('days', { days: r.asReviewer }),
                                    r.items,
                                    r.ended.p50 === null || r.ended.p85 === null ? tWait('noneEnded') : tWait('endedFigures', { count: r.ended.count, p50: r.ended.p50, p85: r.ended.p85 }),
                                    r.waitingNow,
                                ] as const,
                        )}
                    />
                    {now.length > 0 && (
                        <FiguresTable caption={tWait('nowCaption')} columns={[tWait('person'), tWait('item'), tWait('itemTitle'), tWait('age'), tWait('kind.label')]} rows={now} />
                    )}
                    {data?.waitingNowCut && <p className="text-xs text-content-muted">{tWait('nowCut')}</p>}
                </>
            )}
        />
    );
}
