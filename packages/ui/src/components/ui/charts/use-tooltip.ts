import { localPoint } from '@visx/event';
import { TooltipWithBounds } from '@visx/tooltip';
import { least } from 'd3-array';
import { useContext, useEffect, useRef, useState } from 'react';

import { dateToX } from './layout';
import { ChartTooltipSyncContext } from './tooltip-sync';
import type {
    ChartContext,
    ChartTooltipContext,
    ChartXScale,
    Data,
    Datum,
    TimeSeriesDatum,
} from './types';

interface UseTooltipOptions<T extends Datum> {
    chartContext: Pick<ChartContext<T>, 'data' | 'xScale' | 'margin'>;
    /** The datum to rest on while nothing is hovered; `null` rests closed. */
    defaultIndex: number | null;
    onHoverDateChange?: (date: Date | null) => void;
}

/**
 * The hover of a time chart.
 *
 * Only the hovered date is kept, and which datum the tooltip shows and where
 * follows from it on every render. So new data or a new size moves an open
 * tooltip along, and charts that share a date through `ChartTooltipSync` all
 * read the same one: there is nothing to copy between them and no echo.
 */
export function useTooltip<T extends Datum>({
    chartContext: { data, xScale, margin },
    defaultIndex,
    onHoverDateChange,
}: UseTooltipOptions<T>): ChartTooltipContext<T> {
    const [hoverDate, setHoverDate] = useHoverDate();
    const reportedDate = useRef<Date | null>(null);
    const frame = useRef(0);
    const containerRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => () => cancelAnimationFrame(frame.current), []);

    const restingDatum = defaultIndex === null ? undefined : data[defaultIndex];
    const tooltipData = data.find(({ date }) => isSameMoment(date, hoverDate)) ?? restingDatum;
    const shown = {
        tooltipOpen: tooltipData !== undefined,
        tooltipData,
        tooltipLeft: tooltipData && dateToX(xScale, tooltipData.date),
        tooltipTop: tooltipData && 0,
    };

    const hover = (date: Date | null) => {
        // A move still waiting for its frame must not undo this.
        cancelAnimationFrame(frame.current);
        setHoverDate(date);
        if (!isSameMoment(date, reportedDate.current)) {
            reportedDate.current = date;
            onHoverDateChange?.(date);
        }
    };

    const handleTooltip: ChartTooltipContext<T>['handleTooltip'] = (event) => {
        // Each move replaces the one before it, so a frame picks once, for the last.
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
            const pointer = localPoint(event);
            const nearest = pointer && nearestDatum(data, xScale, pointer.x - margin.left);
            if (nearest) hover(nearest.date);
        });
    };

    const updateTooltip: ChartTooltipContext<T>['updateTooltip'] = (next) => {
        const wanted = typeof next === 'function' ? next(shown) : next;
        hover((wanted.tooltipOpen && wanted.tooltipData?.date) || null);
    };

    return {
        ...shown,
        handleTooltip,
        updateTooltip,
        showTooltip: (next) =>
            updateTooltip({ ...(typeof next === 'function' ? next(shown) : next), tooltipOpen: true }),
        hideTooltip: () => hover(null),
        TooltipWrapper: TooltipWithBounds,
        containerRef,
    };
}

/** The date shared by the charts of a `ChartTooltipSync`, or this chart's own outside one. */
function useHoverDate() {
    const own = useState<Date | null>();
    const { tooltipDate, setTooltipDate } = useContext(ChartTooltipSyncContext);
    return setTooltipDate ? ([tooltipDate, setTooltipDate] as const) : own;
}

function isSameMoment(a: Date | null | undefined, b: Date | null | undefined): boolean {
    return a?.getTime() === b?.getTime();
}

/**
 * The datum drawn closest to `x`. On a UTC scale pixels are proportional to
 * time; on a band scale the closest middle belongs to the band under `x`.
 */
function nearestDatum<T extends Datum>(
    data: Data<T>,
    xScale: ChartXScale,
    x: number,
): TimeSeriesDatum<T> | undefined {
    return least(data, ({ date }) => Math.abs(dateToX(xScale, date) - x));
}
