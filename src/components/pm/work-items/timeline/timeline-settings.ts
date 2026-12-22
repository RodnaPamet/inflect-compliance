/**
 * The timeline's settings as the work-item view remembers them (Islestone
 * module A15; in Islestone's `TimelineView.tsx`, same licensor). A file of its
 * own so the list and the board know the defaults without loading the
 * timeline, the scheduling engine or the chart.
 */
import type { TimelineZoom } from './timeline-model';

export interface TimelineSettings {
    zoom: TimelineZoom;
    showCriticalPath: boolean;
    showNoDates: boolean;
}

export const DEFAULT_TIMELINE_SETTINGS: TimelineSettings = { zoom: 'week', showCriticalPath: true, showNoDates: true };

export type TimelineMode = 'chart' | 'table';
