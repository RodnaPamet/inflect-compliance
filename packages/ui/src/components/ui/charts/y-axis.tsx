'use client';

import { AxisLeft } from '@visx/axis';
import { Group } from '@visx/group';
import { getStringWidth } from '@visx/text';
import { useLayoutEffect } from 'react';

import { useChartContext } from './chart-context';
import {
    AXIS_LABEL_FONT_SIZE,
    DEFAULT_Y_AXIS_TICK_AXIS_SPACING,
    formatNumericTick,
    pickYAxisTickCount,
} from './layout';

export interface YAxisProps {
    /** About how many ticks to draw. By default the height of the plot decides. */
    numTicks?: number;
    showGridLines?: boolean;
    /** Leave out ticks between whole numbers, for counts. */
    integerTicks?: boolean;
    /** Exactly these ticks, whatever the other props say. */
    tickValues?: number[];
    tickFormat?: (value: number) => string;
    /** Pixels between the labels and the plot. */
    tickAxisSpacing?: number;
}

export function YAxis({
    numTicks,
    showGridLines = false,
    integerTicks = false,
    tickValues,
    tickFormat = formatNumericTick,
    tickAxisSpacing = DEFAULT_Y_AXIS_TICK_AXIS_SPACING,
}: YAxisProps) {
    const { width, height, margin, yScale, setLeftAxisMargin } = useChartContext();

    const scaleTicks = yScale.ticks(numTicks ?? pickYAxisTickCount(height));
    const ticks =
        tickValues ?? (integerTicks ? scaleTicks.filter(Number.isInteger) : scaleTicks);

    const room = Math.ceil(Math.max(0, ...ticks.map((value) => labelWidth(tickFormat(value))))) + tickAxisSpacing;
    // Before the paint, so nobody sees the plot jump to the right.
    useLayoutEffect(() => setLeftAxisMargin(room), [room, setLeftAxisMargin]);

    return (
        <Group left={margin.left} top={margin.top}>
            {showGridLines &&
                ticks
                    .map((value) => ({ value, y: yScale(value) }))
                    // The x axis draws its own line at the bottom.
                    .filter(({ y }) => y < height)
                    .map(({ value, y }) => (
                        <line
                            key={value}
                            x1={0}
                            x2={width}
                            y1={y}
                            y2={y}
                            stroke="var(--border-subtle)"
                            strokeDasharray="4 4"
                        />
                    ))}
            <AxisLeft
                scale={yScale}
                tickValues={ticks}
                tickFormat={(value) => tickFormat(Number(value))}
                tickLength={tickAxisSpacing}
                tickLabelProps={() => ({
                    fill: 'var(--content-muted)',
                    fontSize: AXIS_LABEL_FONT_SIZE,
                    textAnchor: 'end',
                    verticalAnchor: 'middle',
                })}
                hideTicks
                hideAxisLine
            />
        </Group>
    );
}

/** Zero where text cannot be measured, as in a test without a layout. */
function labelWidth(label: string): number {
    return getStringWidth(label, { fontSize: `${AXIS_LABEL_FONT_SIZE}px` }) ?? 0;
}
