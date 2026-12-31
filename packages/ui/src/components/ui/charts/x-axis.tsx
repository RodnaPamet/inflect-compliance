'use client';

import { AxisBottom } from '@visx/axis';
import { Group } from '@visx/group';
import { useMemo } from 'react';

import { useChartContext, useChartTooltipContext } from './chart-context';
import {
    AXIS_LABEL_FONT_SIZE,
    dateToX,
    formatShortDate,
    pickXAxisTickCount,
    pickXAxisTickValues,
} from './layout';

export interface XAxisProps {
    /** Most labels to draw. By default the width of the plot decides. */
    maxTicks?: number;
    showGridLines?: boolean;
    showAxisLine?: boolean;
    /** Emphasise the last label while nothing is hovered. */
    highlightLast?: boolean;
    tickFormat?: (date: Date) => string;
}

export function XAxis({
    maxTicks,
    showGridLines = false,
    showAxisLine = true,
    highlightLast = true,
    tickFormat = formatShortDate,
}: XAxisProps) {
    const { data, type, width, height, margin, xScale } = useChartContext();
    const { tooltipData } = useChartTooltipContext();

    const tickLimit = maxTicks ?? pickXAxisTickCount(width);
    const ticks = useMemo(() => pickXAxisTickValues(data, tickLimit), [data, tickLimit]);
    const lastIndex = ticks.length - 1;
    const hoveredTime = tooltipData?.date.getTime();

    const isEmphasised = (index: number) =>
        hoveredTime === undefined
            ? highlightLast && index === lastIndex
            : ticks[index]?.getTime() === hoveredTime;

    // The outer labels grow inwards, so they stay inside the chart.
    const anchorOf = (index: number) => {
        if (lastIndex === 0) return 'middle';
        if (index === 0) return 'start';
        return index === lastIndex ? 'end' : 'middle';
    };

    return (
        <Group left={margin.left} top={margin.top}>
            {showGridLines &&
                ticks.map((date, index) => {
                    // An area chart draws its hover line here instead.
                    if (type === 'area' && date.getTime() === hoveredTime) return null;
                    const x = dateToX(xScale, date);
                    const isOuter = index === 0 || index === lastIndex;
                    return (
                        <line
                            key={date.getTime()}
                            x1={x}
                            x2={x}
                            y1={0}
                            y2={height}
                            stroke="var(--border-subtle)"
                            strokeDasharray={isOuter ? undefined : '4 4'}
                        />
                    );
                })}
            <AxisBottom
                top={height}
                scale={xScale}
                tickValues={ticks}
                tickFormat={(date) => tickFormat(date as Date)}
                tickLabelProps={(_, index) => ({
                    fill: isEmphasised(index) ? 'var(--content-emphasis)' : 'var(--content-muted)',
                    fontSize: AXIS_LABEL_FONT_SIZE,
                    textAnchor: anchorOf(index),
                })}
                hideTicks
                hideAxisLine={!showAxisLine}
                stroke="var(--border-default)"
            />
        </Group>
    );
}
