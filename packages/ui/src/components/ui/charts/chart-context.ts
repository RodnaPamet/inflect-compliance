import { createContext, useContext } from 'react';

import type {
    ChartContext as ChartContextValue,
    ChartTooltipContext as ChartTooltipContextValue,
} from './types';

/** Data, scales and sizes of the chart around a component. Steady while a pointer moves. */
export const ChartContext = createContext<ChartContextValue | null>(null);

/** The hover of the chart around a component. Changes with every datum picked. */
export const ChartTooltipContext = createContext<ChartTooltipContextValue | null>(null);

export function useChartContext(): ChartContextValue {
    const chart = useContext(ChartContext);
    if (chart === null) {
        throw new Error('No chart context: render this component inside a chart such as TimeSeriesChart');
    }
    return chart;
}

export function useChartTooltipContext(): ChartTooltipContextValue {
    const tooltip = useContext(ChartTooltipContext);
    if (tooltip === null) {
        throw new Error('No chart tooltip context: render this component inside a chart such as TimeSeriesChart');
    }
    return tooltip;
}
