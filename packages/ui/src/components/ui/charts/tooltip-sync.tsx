'use client';

import { createContext, useMemo, useState, type ReactNode } from 'react';

export interface ChartTooltipSyncValue {
    /** `undefined` until somebody hovers, `null` once the hover has ended. */
    tooltipDate?: Date | null;
    setTooltipDate?: (date: Date | null) => void;
}

/** Empty outside a `ChartTooltipSync`: a chart there keeps its hover to itself. */
export const ChartTooltipSyncContext = createContext<ChartTooltipSyncValue>({});

/** Charts under one `ChartTooltipSync` share one hovered date. */
export function ChartTooltipSync({ children }: { children: ReactNode }) {
    const [tooltipDate, setTooltipDate] = useState<Date | null>();
    const value = useMemo(() => ({ tooltipDate, setTooltipDate }), [tooltipDate]);

    return <ChartTooltipSyncContext.Provider value={value}>{children}</ChartTooltipSyncContext.Provider>;
}
