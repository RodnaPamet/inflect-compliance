'use client';

import { Group } from '@visx/group';
import { ParentSize } from '@visx/responsive';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState, type ReactNode } from 'react';

import { ChartContext, ChartTooltipContext, useChartContext, useChartTooltipContext } from './chart-context';
import { ChartTooltipContainer } from './interaction';
import {
    DEFAULT_CHART_MARGIN,
    buildTimeSeriesXScale,
    buildYScale,
    computeYDomain,
    getDateExtent,
    resolveChartMargin,
    resolveChartPadding,
} from './layout';
import type { ChartContext as ChartContextValue, ChartProps, Datum } from './types';
import { useTooltip } from './use-tooltip';

export interface TimeSeriesChartProps<T extends Datum> extends ChartProps<T> {
    /** Shown in place of the chart when there is nothing to draw. */
    emptyState?: ReactNode;
    /** For the box that is measured. The chart fills it. */
    className?: string;
    /** What the chart says, for those who do not see it. */
    ariaLabel?: string;
    /** Axes and shapes. */
    children?: ReactNode;
}

/** A chart over time that fits its parent. Axes and shapes are its children. */
export function TimeSeriesChart<T extends Datum>({
    emptyState,
    className = 'relative',
    ...chart
}: TimeSeriesChartProps<T>) {
    const isEmpty = chart.data.length === 0 || chart.series.length === 0;

    return (
        <ParentSize className={className}>
            {({ width, height }) => {
                if (width <= 0 || height <= 0) return null;
                if (isEmpty) return emptyState ?? <NoData width={width} height={height} />;
                return <MeasuredChart {...chart} outerWidth={width} outerHeight={height} />;
            }}
        </ParentSize>
    );
}

function NoData({ width, height }: { width: number; height: number }) {
    const t = useTranslations('common.chart');
    return (
        <div
            role="status"
            data-chart-empty
            className="flex items-center justify-center text-center text-sm text-content-muted"
            style={{ width, height }}
        >
            {t('noDataForRange')}
        </div>
    );
}

type MeasuredChartProps<T extends Datum> = Omit<TimeSeriesChartProps<T>, 'emptyState' | 'className'> & {
    outerWidth: number;
    outerHeight: number;
};

function MeasuredChart<T extends Datum>({
    outerWidth,
    outerHeight,
    ariaLabel,
    children,
    data,
    series,
    type = 'area',
    tooltipContent,
    tooltipClassName = '',
    defaultTooltipIndex = null,
    onHoverDateChange,
    margin: ownMargin = DEFAULT_CHART_MARGIN,
    padding: ownPadding,
}: MeasuredChartProps<T>) {
    const [leftAxisMargin, setLeftAxisMargin] = useState<number>();
    // Growing only: a plot that also shrank could change the labels that made it shrink.
    const growLeftAxisMargin = useCallback(
        (pixels: number) => setLeftAxisMargin((current = 0) => Math.max(current, pixels)),
        [],
    );

    const margin = useMemo(() => resolveChartMargin(ownMargin, leftAxisMargin), [ownMargin, leftAxisMargin]);
    const padding = useMemo(() => resolveChartPadding(type, ownPadding), [type, ownPadding]);
    const width = Math.max(0, outerWidth - margin.left - margin.right);
    const height = Math.max(0, outerHeight - margin.top - margin.bottom);

    const { startDate, endDate } = useMemo(() => getDateExtent(data), [data]);
    const { minY, maxY } = useMemo(() => computeYDomain({ data, series, type }), [data, series, type]);
    const xScale = useMemo(
        () => buildTimeSeriesXScale({ data, startDate, endDate, width, type }),
        [data, startDate, endDate, width, type],
    );
    const yScale = useMemo(() => buildYScale({ minY, maxY, padding, height }), [minY, maxY, padding, height]);

    const chartContext = useMemo<ChartContextValue<T>>(
        () => ({
            data,
            series,
            type,
            tooltipContent: tooltipContent ?? ((datum) => String(series[0]?.valueAccessor(datum) ?? '')),
            tooltipClassName,
            defaultTooltipIndex,
            onHoverDateChange,
            margin,
            padding,
            width,
            height,
            startDate,
            endDate,
            xScale,
            yScale,
            minY,
            maxY,
            leftAxisMargin,
            setLeftAxisMargin: growLeftAxisMargin,
        }),
        [
            data,
            series,
            type,
            tooltipContent,
            tooltipClassName,
            defaultTooltipIndex,
            onHoverDateChange,
            margin,
            padding,
            width,
            height,
            startDate,
            endDate,
            xScale,
            yScale,
            minY,
            maxY,
            leftAxisMargin,
            growLeftAxisMargin,
        ],
    );

    const tooltip = useTooltip<T>({ chartContext, defaultIndex: defaultTooltipIndex, onHoverDateChange });
    const { TooltipWrapper, containerRef, handleTooltip, hideTooltip, tooltipData } = tooltip;

    return (
        <ChartContext.Provider value={chartContext}>
            <ChartTooltipContext.Provider value={tooltip}>
                <svg
                    width={outerWidth}
                    height={outerHeight}
                    role="img"
                    aria-label={ariaLabel}
                    data-chart="time-series"
                    data-chart-type={type}
                >
                    <HoveredBand />
                    {children}
                    <HoveredPoints />
                    <rect
                        x={margin.left}
                        y={margin.top}
                        width={width}
                        height={height}
                        fill="transparent"
                        onMouseMove={handleTooltip}
                        onMouseLeave={hideTooltip}
                        onTouchStart={handleTooltip}
                        onTouchMove={handleTooltip}
                        onTouchEnd={hideTooltip}
                        onTouchCancel={hideTooltip}
                    />
                </svg>
                <div ref={containerRef} className="pointer-events-none absolute inset-0">
                    {tooltipData && (
                        <TooltipWrapper
                            // The wrapper measures itself only when it mounts, and it needs
                            // the width of this content to choose the side with room.
                            key={tooltipData.date.getTime()}
                            left={margin.left + (tooltip.tooltipLeft ?? 0)}
                            top={margin.top + (tooltip.tooltipTop ?? 0)}
                            offsetTop={0}
                            unstyled
                            applyPositionStyle
                        >
                            <ChartTooltipContainer className={tooltipClassName}>
                                {chartContext.tooltipContent(tooltipData)}
                            </ChartTooltipContainer>
                        </TooltipWrapper>
                    )}
                </div>
            </ChartTooltipContext.Provider>
        </ChartContext.Provider>
    );
}

/** A faint column behind the hovered band of a bar chart. */
function HoveredBand() {
    const { xScale, margin, height } = useChartContext();
    const { tooltipLeft } = useChartTooltipContext();
    if (!('bandwidth' in xScale) || tooltipLeft === undefined) return null;

    // As wide as a step, so that it shows on both sides of a full bar.
    const columnWidth = xScale.step();
    return (
        <rect
            data-chart-hover-band
            x={margin.left + tooltipLeft - columnWidth / 2}
            y={margin.top}
            width={columnWidth}
            height={height}
            fill="var(--content-muted)"
            fillOpacity={0.1}
        />
    );
}

/** The line at the hovered datum of an area chart, with a dot on each series. */
function HoveredPoints() {
    const { type, series, margin, height, yScale } = useChartContext();
    const { tooltipData, tooltipLeft } = useChartTooltipContext();
    if (type !== 'area' || !tooltipData || tooltipLeft === undefined) return null;

    return (
        <Group left={margin.left + tooltipLeft} top={margin.top}>
            <line data-chart-hover-line y1={0} y2={height} stroke="var(--border-emphasis)" />
            {series
                .filter(({ isActive }) => isActive)
                .map(({ id, valueAccessor, colorClassName = 'text-brand-emphasis' }) => {
                    const value = valueAccessor(tooltipData);
                    return value == null ? null : (
                        <circle
                            key={id}
                            data-chart-hover-dot={id}
                            className={colorClassName}
                            cy={yScale(value)}
                            r={4}
                            fill="currentColor"
                        />
                    );
                })}
        </Group>
    );
}
