'use client';

/**
 * The chart region (Islestone module A15; Islestone's `TimelineChart.tsx`,
 * same licensor; the roadmap's too, A16e, with its own `region` label): the widget's adapter loaded with `next/dynamic` and
 * `ssr: false`, so its code ships only on a timeline, and held behind an
 * error boundary that points to the schedule table, which shows the same rows
 * (Islestone's decision 203). The region is labelled and described for
 * assistive technology: the widget's own rows are not exposed to it.
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Component, useState, type ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';

import type * as SvarAdapterModule from './svar-adapter';
import type { TimelineAdapterProps } from './svar-adapter';

/** The loaded module, once `preloadTimelineChart` or `dynamic` has loaded it. */
let loaded: typeof SvarAdapterModule | null = null;
const loadAdapter = () =>
    import('./svar-adapter').then((m) => {
        loaded = m;
        return m;
    });

/**
 * Start loading the widget's code before the rows arrive: the
 * timeline calls it when it mounts in chart mode, so the chunk downloads and
 * evaluates while the read is in flight instead of after it. The module
 * system loads it once; `dynamic` below resolves from the same promise, and a
 * chart rendered after it has loaded draws at once, without `dynamic`'s
 * loading render.
 */
export function preloadTimelineChart(): void {
    void loadAdapter().catch(() => undefined);
}

const Adapter = dynamic(loadAdapter, {
    ssr: false,
    loading: () => <Skeleton className="h-full min-h-96 w-full" />,
});

class ChartBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    override render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

/** The widget's adapter: the loaded module when it is there, else `dynamic`'s loader. Read once per mount, so it never swaps under a mounted chart. */
function Loaded(props: TimelineAdapterProps) {
    const [Widget] = useState(() => loaded?.default ?? Adapter);
    return <Widget {...props} />;
}

export function TimelineChart({ fallback, region, ...adapter }: TimelineAdapterProps & { fallback: ReactNode; region?: { label: string; description: string; id: string } }) {
    const tChart = useTranslations('modules.pm.workItems.timeline');
    const id = region?.id ?? 'pm-timeline-chart';
    return (
        <div role="region" aria-label={region?.label ?? tChart('chartLabel')} aria-describedby={`${id}-description`} className="h-full min-h-0" data-testid={id}>
            <p id={`${id}-description`} className="sr-only">
                {region?.description ?? tChart('chartDescription')}
            </p>
            <ChartBoundary fallback={fallback}>
                <Loaded {...adapter} />
            </ChartBoundary>
        </div>
    );
}
