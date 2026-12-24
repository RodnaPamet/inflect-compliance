'use client';

/**
 * "Chance finished by" (Islestone module A23c; Islestone's
 * `components/analytics/charts/ChanceByDateCurve.tsx`, sub-phase 3.6c, same
 * licensor, itself made from Platform's
 * `components/ui/charts/loss-exceedance-curve.tsx`): for each working day,
 * the share of trials whose items are all done by it, as a step curve, with
 * the 50, 85 and 95 percent likely dates and the scope's due date as dashed
 * lines. The marks' names stand on rows of their own, so dates a day apart
 * never write over each other.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { AxisBottom, AxisLeft } from '@visx/axis';
import { curveStepAfter } from '@visx/curve';
import { Group } from '@visx/group';
import { ParentSize } from '@visx/responsive';
import { scaleLinear, scaleUtc } from '@visx/scale';
import { Area, LinePath } from '@visx/shape';

import { formatDate, formatDateCompact } from '@inflect/ui/lib/format-date';

const ROW = 14;
const MARGIN = { right: 28, bottom: 28, left: 52 };
const LINE_CLASS = 'text-content-info';
const MARK_CLASS = 'text-content-muted';
const DUE_CLASS = 'text-content-error';
const TICK_LABEL = { className: 'fill-content-muted text-xs' };
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

export interface CurvePoint {
    date: string;
    /** The share of trials finished by the day, 0 to 1. */
    share: number;
}

export interface CurveMark {
    date: string;
    label: string;
    due?: boolean;
}

interface CurveProps {
    points: readonly CurvePoint[];
    marks: readonly CurveMark[];
}

function Inner({ points, marks, width, height }: CurveProps & { width: number; height: number }) {
    const t = useTranslations('modules.pm.analytics.forecast.curve');
    const top = marks.length * ROW + 4;
    const innerW = Math.max(0, width - MARGIN.left - MARGIN.right);
    const innerH = Math.max(0, height - top - MARGIN.bottom);
    const first = points[0]!.date;
    const last = [points[points.length - 1]!.date, ...marks.map((m) => m.date)].sort().at(-1)!;
    const x = useMemo(() => scaleUtc({ domain: [day(first), day(last)], range: [0, innerW] }), [first, last, innerW]);
    const y = useMemo(() => scaleLinear({ domain: [0, 1], range: [innerH, 0] }), [innerH]);
    // The curve starts from nothing finished on the first finishing day.
    const series = [{ date: first, share: 0 }, ...points];
    return (
        <svg width={width} height={height} className="overflow-visible">
            <Group left={MARGIN.left} top={top}>
                <Area<CurvePoint> data={series} x={(d) => x(day(d.date))} y0={() => innerH} y1={(d) => y(d.share)} curve={curveStepAfter} className={LINE_CLASS} fill="currentColor" fillOpacity={0.12} />
                <LinePath<CurvePoint> data={series} x={(d) => x(day(d.date))} y={(d) => y(d.share)} curve={curveStepAfter} className={LINE_CLASS} stroke="currentColor" strokeWidth={2} />
                {marks.map((m, i) => {
                    const mx = x(day(m.date));
                    const labelY = -4 - (marks.length - 1 - i) * ROW;
                    return (
                        <g key={`${m.label}-${m.date}`} data-testid={m.due ? 'pm-forecast-curve-due' : 'pm-forecast-curve-mark'}>
                            <title>{`${m.label}: ${formatDate(m.date)}`}</title>
                            <line x1={mx} x2={mx} y1={labelY + 2} y2={innerH} className={m.due ? DUE_CLASS : MARK_CLASS} stroke="currentColor" strokeWidth={1.5} strokeDasharray="4 3" />
                            <text x={mx} y={labelY} textAnchor="middle" className="fill-content-muted text-xs">
                                {m.label}
                            </text>
                        </g>
                    );
                })}
                {/* A step's own day and chance, on hover. */}
                {points.map((p) => (
                    <circle key={p.date} cx={x(day(p.date))} cy={y(p.share)} r={6} fill="transparent">
                        <title>{`${formatDate(p.date)}: ${t('percent', { value: Math.round(p.share * 100) })}`}</title>
                    </circle>
                ))}
                <AxisLeft scale={y} numTicks={4} tickFormat={(v) => t('percent', { value: Math.round(Number(v) * 100) })} stroke="currentColor" tickStroke="currentColor" tickLabelProps={TICK_LABEL} />
                <AxisBottom
                    top={innerH}
                    scale={x}
                    numTicks={Math.max(2, Math.floor(innerW / 80))}
                    tickFormat={(v) => formatDateCompact((v as Date).toISOString().slice(0, 10))}
                    stroke="currentColor"
                    tickStroke="currentColor"
                    tickLabelProps={TICK_LABEL}
                />
            </Group>
        </svg>
    );
}

export function ChanceByDateCurve({ ariaLabel, ...chart }: CurveProps & { ariaLabel: string }) {
    return (
        <div className="h-full w-full" role="img" aria-label={ariaLabel} data-testid="pm-forecast-curve">
            <ParentSize>{({ width, height }) => (width > 0 && height > 0 && chart.points.length > 0 ? <Inner {...chart} width={width} height={height} /> : null)}</ParentSize>
        </div>
    );
}
