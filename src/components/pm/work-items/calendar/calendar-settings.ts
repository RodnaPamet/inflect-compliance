/**
 * The calendar's settings as the work-item view remembers them (Islestone
 * module A17; in Islestone's `CalendarView.tsx`, same licensor). A file of its
 * own so the list and the board know the defaults without loading the
 * calendar or the timeline's dialogs behind it.
 */
export interface CalendarSettings {
    showCycles: boolean;
    showMilestones: boolean;
}

export const DEFAULT_CALENDAR_SETTINGS: CalendarSettings = { showCycles: true, showMilestones: true };
