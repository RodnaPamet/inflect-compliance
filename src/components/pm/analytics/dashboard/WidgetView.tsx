'use client';

/**
 * One dashboard widget (Islestone module A23d; Islestone's
 * `components/analytics/dashboard/WidgetView.tsx`, sub-phase 3.6d, same
 * licensor; its owner decisions 327 and 328): its type's chart over its own
 * scope (the list's filters) and window, each read its own SWR key under the
 * viewer's own visibility and keys, so one slow chart never holds the others
 * and a shared dashboard shows each viewer only what they may see. Every chart
 * keeps its table. A widget whose stored configuration no longer parses says
 * so.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState, type ReactNode } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { BurnUpChart } from '@/components/pm/cycles/BurnUpChart';
import type { WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { resolveWidgetWindow, scopeAsListFilters, type DashboardWidgetData, type WidgetShape } from '@/lib/pm/analytics/dashboard';
import type { AnalyticsMeasure } from '@/lib/pm/analytics/types';

import type { SectionOverrides } from '../ChartSection';
import { CountsFigures } from '../CountsFigures';
import { CycleTimeChart, LeadTimeChart } from '../DurationCharts';
import { FlowChart } from '../FlowChart';
import { ForecastPanel } from '../forecast/ForecastPanel';
import { ForecastSheet } from '../forecast/ForecastSheet';
import type { ForecastChoices } from '../forecast/use-forecast';
import { ThroughputChart } from '../ThroughputChart';
import { TimeWaitingChart } from '../TimeWaitingChart';
import { useAnalytics, type AnalyticsWindow } from '../use-analytics';

/** A widget's frame when its chart is not a `ChartSection` (the counts, the forecast, a widget that cannot draw). */
function WidgetFrame({ title, actions, frame, testId, children }: { title: string; actions?: ReactNode; frame?: ReactNode; testId?: string; children: ReactNode }) {
    return (
        <section aria-label={title} className="flex h-full min-h-0 flex-col gap-tight overflow-hidden rounded-lg border border-border-subtle bg-bg-default p-4" data-testid={testId}>
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={3} as="h2">
                    {title}
                </Heading>
                {actions && <div className="flex items-center gap-1">{actions}</div>}
            </div>
            {frame && <p className="text-xs text-content-muted">{frame}</p>}
            {/* It scrolls in its tile, so the keyboard reaches it. */}
            <div role="group" aria-label={title} tabIndex={0} className="min-h-0 flex-1 overflow-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]">
                {children}
            </div>
        </section>
    );
}

interface ReadProps {
    filters: WorkItemListFilters;
    window: AnalyticsWindow;
    section: SectionOverrides & { title: string };
}

function ThroughputRead({ filters, window, section, bin }: ReadProps & { bin: 'day' | 'week' }) {
    return <ThroughputChart read={useAnalytics('throughput', filters, window, { bin })} section={section} />;
}

function CycleTimeRead({ filters, window, section }: ReadProps) {
    return <CycleTimeChart read={useAnalytics('durations', filters, window)} section={section} />;
}

function LeadTimeRead({ filters, window, section }: ReadProps) {
    return <LeadTimeChart read={useAnalytics('durations', filters, window, { measure: 'lead' })} section={section} />;
}

function FlowRead({ filters, window, section }: ReadProps) {
    // The burn-up in items is the same read, so a dashboard with both over one scope asks once.
    return <FlowChart read={useAnalytics('flow', filters, window, { burnUp: '1' })} section={section} />;
}

function WaitingRead({ filters, window, section }: ReadProps) {
    return <TimeWaitingChart read={useAnalytics('waiting', filters, window)} section={section} />;
}

function CountsRead({ filters, window, section }: ReadProps) {
    return (
        <WidgetFrame {...section}>
            <CountsFigures read={useAnalytics('counts', filters, window)} />
        </WidgetFrame>
    );
}

function BurnUpRead({ filters, window, section, initial }: ReadProps & { initial: AnalyticsMeasure }) {
    const tChart = useTranslations('modules.pm.analytics.chart');
    const tWidget = useTranslations('modules.pm.analytics.dashboards.widget');
    // The stored measure is where the widget starts; a viewer may switch it without changing the dashboard.
    const [chosen, setChosen] = useState<AnalyticsMeasure>(initial);
    const items = useAnalytics('flow', filters, window, { burnUp: '1' });
    const offered = items.data?.burnUp?.measures ?? ['items'];
    // A scope that no longer estimates in the chosen unit is counted in items, and says so.
    const measure = offered.includes(chosen) ? chosen : 'items';
    const read = useAnalytics('flow', filters, window, { burnUp: '1', measure: measure === 'items' ? undefined : measure });
    const burnUp = read.data?.burnUp;
    if (read.tooLarge || read.error) {
        return (
            <WidgetFrame {...section}>
                <p role={read.error ? 'alert' : 'status'} className={`text-sm ${read.error ? 'text-content-error' : 'text-content-muted'}`}>
                    {read.tooLarge ? tChart(`tooLarge.${read.tooLarge.what}`, { count: read.tooLarge.count, limit: read.tooLarge.limit }) : tChart('failed')}
                </p>
            </WidgetFrame>
        );
    }
    return (
        <div className="flex h-full min-h-0 flex-col gap-tight overflow-hidden rounded-lg border border-border-subtle bg-bg-default p-4" data-testid={section.testId}>
            {items.data && chosen !== measure && (
                <p role="status" className="text-xs text-content-muted">
                    {tWidget('measureUnavailable')}
                </p>
            )}
            <div className="min-h-0 flex-1">
                <BurnUpChart
                    points={burnUp?.points ?? []}
                    loading={read.isLoading && !read.data}
                    measure={burnUp?.measure ?? 'items'}
                    selected={measure}
                    measures={burnUp?.measures ?? offered}
                    onMeasure={setChosen}
                    heading={section.title}
                    frame={section.frame}
                    actions={section.actions}
                    fill
                />
            </div>
        </div>
    );
}

function ForecastRead({ filters, config, section }: { filters: WorkItemListFilters; config: Extract<WidgetShape, { type: 'FORECAST' }>['config']; section: SectionOverrides & { title: string } }) {
    const tForecast = useTranslations('modules.pm.analytics.forecast');
    const stored = useMemo<ForecastChoices>(() => ({ historyWeeks: config.historyWeeks, share: config.share, basedOn: config.basedOn }), [config]);
    // The stored choices are where the widget starts; its details may try others without changing the dashboard.
    const [choices, setChoices] = useState<ForecastChoices>(stored);
    const [open, setOpen] = useState(false);
    return (
        <WidgetFrame
            {...section}
            actions={
                <>
                    <Button
                        variant="ghost"
                        size="sm"
                        text={tForecast('details')}
                        onClick={() => {
                            setChoices(stored);
                            setOpen(true);
                        }}
                    />
                    {section.actions}
                </>
            }
        >
            <ForecastPanel filters={filters} choices={stored} onChoices={setChoices} />
            <ForecastSheet open={open} onClose={() => setOpen(false)} filters={filters} choices={choices} onChoices={setChoices} />
        </WidgetFrame>
    );
}

function WindowedChart({ shape, ...props }: ReadProps & { shape: Exclude<WidgetShape, { type: 'FORECAST' }> }) {
    switch (shape.type) {
        case 'COUNTS':
            return <CountsRead {...props} />;
        case 'THROUGHPUT':
            return <ThroughputRead {...props} bin={shape.config.bin} />;
        case 'CYCLE_TIME':
            return <CycleTimeRead {...props} />;
        case 'LEAD_TIME':
            return <LeadTimeRead {...props} />;
        case 'CUMULATIVE_FLOW':
            return <FlowRead {...props} />;
        case 'BURN_UP':
            return <BurnUpRead {...props} initial={shape.config.measure} />;
        case 'TIME_WAITING':
            return <WaitingRead {...props} />;
    }
}

export interface DashboardWidgetViewProps {
    widget: DashboardWidgetData;
    /** Today in the workspace calendar's zone: a window of weeks ends on it. */
    today: string;
    /** The widget's settings and removal in edit mode. */
    actions?: ReactNode;
}

/** What a widget shows, dispatched on its type. */
export function DashboardWidgetView({ widget, today, actions }: DashboardWidgetViewProps) {
    const tTypes = useTranslations('modules.pm.analytics.dashboards.types');
    const t = useTranslations('modules.pm.analytics.dashboards.widget');
    const config = useWorkConfig();
    const shape = widget.shape;
    const filters = useMemo(() => (shape ? scopeAsListFilters(shape.config.scope) : {}), [shape]);
    const frame = { title: widget.title ?? tTypes(widget.type), actions, testId: `pm-dashboard-widget-${widget.id}` };
    if (!shape) {
        return (
            <WidgetFrame {...frame}>
                <p className="text-sm text-content-muted">{t('unreadable')}</p>
            </WidgetFrame>
        );
    }
    const filtered = Object.keys(filters).length;
    const scope = filtered > 0 ? t('scopeFiltered', { count: filtered }) : t('scopeAll');
    if (shape.type === 'FORECAST') return <ForecastRead filters={filters} config={shape.config} section={{ ...frame, frame: t('forecastFrame', { scope }) }} />;
    const window = shape.config.window;
    const team = window.kind === 'cycle' ? (config.teams.find((x) => x.id === window.teamId)?.name ?? t('removedTeam')) : '';
    const dates = resolveWidgetWindow(window, today, config.cycles);
    if (!dates) {
        return (
            <WidgetFrame {...frame}>
                <p className="text-sm text-content-muted">{t('noCurrentCycle', { team })}</p>
            </WidgetFrame>
        );
    }
    const over = window.kind === 'weeks' ? t('windowWeeks', { weeks: window.weeks }) : t('windowCycle', { team });
    return <WindowedChart shape={shape} filters={filters} window={{ from: dates.from, to: dates.to }} section={{ ...frame, frame: t('frame', { window: over, scope }), fill: true }} />;
}
