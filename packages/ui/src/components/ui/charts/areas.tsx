'use client';

import { cn } from '@inflect/ui/lib/cn';
import { LinearGradient } from '@visx/gradient';
import { Group } from '@visx/group';
import { area, line } from '@visx/shape';
import { motion, useReducedMotion, type Transition } from 'motion/react';
import { useId } from 'react';

import { useChartContext, useChartTooltipContext } from './chart-context';
import { ChartGloss, chartGlossId } from './chart-gloss';
import { dateToX } from './layout';
import type { Series, TimeSeriesDatum } from './types';

export interface AreaSeriesStyle {
    /** The series this style is for. */
    id: string;
    /** Colour of the line and of the latest-value dot, as a `text-*` class. */
    lineClassName?: string;
    /** Colour the area fades out from, as a `text-*` class. */
    gradientClassName?: string;
}

export interface AreasProps {
    seriesStyles?: AreaSeriesStyle[];
    /** Mark the last value while nothing is hovered. */
    showLatestValueCircle?: boolean;
}

const RISE = { duration: 0.4, ease: 'easeOut' } as const;
const NO_MOTION = { duration: 0 };

/** The active series of an `area` chart: a line each, over an area that fades to the baseline. */
export function Areas({ seriesStyles, showLatestValueCircle = true }: AreasProps) {
    const { data, series, margin, xScale, yScale, height, startDate, endDate } = useChartContext();
    // Two charts on a page may name their series alike, so ids start from the instance.
    const chartId = `areas-${useId().replace(/\W/g, '')}`;
    const transition = useReducedMotion() ? NO_MOTION : RISE;

    if ('bandwidth' in xScale) {
        throw new Error('Areas need a time scale: use them in a chart of type "area"');
    }

    const latest = data.at(-1);

    /** The outline and the filled shape of a series, with its values at the heights `yOf` gives. */
    const shapesOf = ({ valueAccessor }: Series, yOf: (value: number) => number) => {
        const x = (datum: TimeSeriesDatum) => dateToX(xScale, datum.date);
        // Asked only where `defined` holds, so never of a gap.
        const y = (datum: TimeSeriesDatum) => yOf(valueAccessor(datum) ?? 0);
        const defined = (datum: TimeSeriesDatum) => valueAccessor(datum) != null;
        return {
            outline: line<TimeSeriesDatum>({ x, y, defined })(data) ?? '',
            filled: area<TimeSeriesDatum>({ x, y1: y, y0: height, defined })(data) ?? '',
        };
    };

    return (
        <Group left={margin.left} top={margin.top}>
            <defs>
                <ChartGloss id={chartGlossId(chartId)} intensity="subtle" />
            </defs>
            {/* One shape moves into another only point by point. Other dates, or
                more of them, are another drawing: the key starts it afresh. */}
            <g key={`${startDate.getTime()}-${endDate.getTime()}-${data.length}`}>
                {series
                    .filter(({ isActive }) => isActive)
                    .map((entry, index) => {
                        const style = seriesStyles?.find(({ id }) => id === entry.id);
                        const lineClassName = cn(entry.colorClassName ?? 'text-brand-emphasis', style?.lineClassName);
                        const fadeId = `${chartId}-fade-${index}`;
                        const flat = shapesOf(entry, () => height);
                        const shape = shapesOf(entry, yScale);
                        const latestValue = latest && entry.valueAccessor(latest);

                        return (
                            <g key={entry.id} data-chart-area={entry.id}>
                                {/* A gradient's `currentColor` is the colour at the gradient,
                                    not at the shape it fills: both sit under this class. */}
                                <g className={cn(entry.colorClassName ?? 'text-brand-default', style?.gradientClassName)}>
                                    <LinearGradient
                                        id={fadeId}
                                        from="currentColor"
                                        fromOpacity={0.25}
                                        to="currentColor"
                                        toOpacity={0}
                                    />
                                    <motion.path
                                        initial={{ d: flat.filled }}
                                        animate={{ d: shape.filled }}
                                        transition={transition}
                                        fill={`url(#${fadeId})`}
                                    />
                                </g>
                                <motion.path
                                    initial={{ d: flat.filled }}
                                    animate={{ d: shape.filled }}
                                    transition={transition}
                                    fill={`url(#${chartGlossId(chartId)})`}
                                    aria-hidden="true"
                                    pointerEvents="none"
                                />
                                <motion.path
                                    initial={{ d: flat.outline }}
                                    animate={{ d: shape.outline }}
                                    transition={transition}
                                    className={lineClassName}
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={2}
                                    strokeLinejoin="round"
                                />
                                {showLatestValueCircle && latest && latestValue != null && (
                                    <LatestValueDot
                                        className={lineClassName}
                                        x={dateToX(xScale, latest.date)}
                                        y={yScale(latestValue)}
                                        baseline={height}
                                        transition={transition}
                                    />
                                )}
                            </g>
                        );
                    })}
            </g>
        </Group>
    );
}

interface LatestValueDotProps {
    className: string;
    x: number;
    y: number;
    baseline: number;
    transition: Transition;
}

/**
 * Stays mounted under a hover, only hidden, so that it travels with its line
 * and does not rise again each time the pointer leaves. Apart from `Areas`,
 * so that a hover does not work out every path again.
 */
function LatestValueDot({ className, x, y, baseline, transition }: LatestValueDotProps) {
    const { tooltipData } = useChartTooltipContext();
    return (
        <motion.circle
            data-chart-latest-value
            className={className}
            visibility={tooltipData ? 'hidden' : 'visible'}
            initial={{ cx: x, cy: baseline }}
            animate={{ cx: x, cy: y }}
            transition={transition}
            r={4}
            fill="currentColor"
        />
    );
}
