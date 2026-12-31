'use client';

/**
 * A dashboard's widgets in their places (Islestone module A23d; the grid of
 * Islestone's `components/analytics/dashboard/DashboardView.tsx`, sub-phase
 * 3.6d, same licensor): the shared `DashboardGrid` over the module's widgets,
 * dragged by their handle and resized in edit mode, or moved and resized by
 * the grid's own button (#6905). A file of its own, so the grid and the chart
 * libraries load behind the page's header (`next/dynamic`).
 */
import { GripVertical } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { Button } from '@/components/ui/button';
import { DashboardGrid, type WidgetLayoutChange } from '@/components/ui/dashboard-widgets/DashboardGrid';
import type { DashboardWidgetData } from '@/lib/pm/analytics/dashboard';

import { DashboardWidgetView } from './WidgetView';

const HANDLE = 'pm-dashboard-drag-handle';

export interface WidgetGridProps {
    widgets: DashboardWidgetData[];
    today: string;
    editing: boolean;
    onLayoutChange: (changes: WidgetLayoutChange[]) => void;
    onSettings: (widget: DashboardWidgetData) => void;
    onRemove: (widget: DashboardWidgetData, title: string) => void;
}

export function WidgetGrid({ widgets, today, editing, onLayoutChange, onSettings, onRemove }: WidgetGridProps) {
    const t = useTranslations('modules.pm.analytics.dashboards');
    const nameOf = useCallback((w: DashboardWidgetData) => w.title ?? t(`types.${w.type}`), [t]);
    return (
        <DashboardGrid<DashboardWidgetData>
            widgets={widgets}
            editable={editing}
            onLayoutChange={onLayoutChange}
            rowHeight={56}
            draggableHandle={`.${HANDLE}`}
            widgetName={nameOf}
            renderWidget={(w, placement) => {
                const name = nameOf(w);
                return (
                    <DashboardWidgetView
                        widget={w}
                        today={today}
                        actions={
                            editing ? (
                                <>
                                    <span className={`${HANDLE} cursor-move select-none px-1 text-content-subtle`} aria-hidden title={t('dragHint')} data-testid={`pm-dashboard-drag-${w.id}`}>
                                        <GripVertical className="size-4" />
                                    </span>
                                    {placement}
                                    <Button variant="ghost" size="sm" text={t('widgetSettings')} aria-label={t('widgetSettingsAria', { name })} onClick={() => onSettings(w)} />
                                    <Button variant="ghost" size="sm" text={t('removeWidget')} aria-label={t('removeWidgetAria', { name })} onClick={() => onRemove(w, name)} />
                                </>
                            ) : undefined
                        }
                    />
                );
            }}
        />
    );
}
