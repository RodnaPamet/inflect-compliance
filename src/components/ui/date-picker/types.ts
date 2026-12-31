/**
 * The types that the date pickers share.
 *
 * A date of the application is `DateValue`: the UTC midnight of a day, or null
 * for "none". react-day-picker says undefined where the application says null,
 * so a range has two shapes, and `date-utils.ts` turns one into the other.
 */

import type { ReactNode } from 'react';
import type { DayPickerProps, Matcher } from 'react-day-picker';

// ─── Values ───────────────────────────────────────────────────────────

export type DateValue = Date | null;

/** From a day to a day. Null leaves that end open. */
export interface DateRangeValue {
    from: DateValue;
    to: DateValue;
}

/** A range as react-day-picker takes and gives it. */
export interface DateRange {
    from: Date | undefined;
    to?: Date | undefined;
}

// ─── Presets ──────────────────────────────────────────────────────────

/** A row of the preset list: what it says, whatever it stands for. */
export interface Preset {
    id: string;
    label: string;
    /** The key that picks the row while the picker is open. */
    shortcut?: string;
    tooltipContent?: ReactNode;
}

export interface DatePreset extends Preset {
    date: Date;
}

export interface DateRangePreset extends Preset {
    dateRange: DateRange;
}

/** A preset such as "yesterday", which is a day only once it is known what "now" is. */
export interface ResolvableDatePreset extends Preset {
    resolve: (now: Date) => DateValue;
}

export interface ResolvableDateRangePreset extends Preset {
    resolve: (now: Date) => DateRangeValue;
}

// ─── Props ────────────────────────────────────────────────────────────

/** With `value` the caller holds the date; without it the picker does, from `defaultValue` on. */
export interface ControlledDateValueProps {
    value?: DateValue;
    defaultValue?: DateValue;
    onChange?: (value: DateValue) => void;
}

/** The same for a range. */
export interface ControlledDateRangeProps {
    value?: DateRangeValue;
    defaultValue?: DateRangeValue;
    onChange?: (range: DateRangeValue) => void;
}

/** What the picker of a day and the picker of a range have in common. */
export interface PickerProps {
    /** Goes on the trigger, so that a `<label htmlFor>` reaches it. */
    id?: string;
    className?: string;
    /** Shown while nothing is chosen. */
    placeholder?: string;
    /** Turns the whole picker off. */
    disabled?: boolean;
    /** The days that cannot be chosen. */
    disabledDays?: Matcher | Matcher[];
    /** The first and the last day that can be chosen, as local midnights. */
    fromDate?: Date;
    toDate?: Date;
    required?: boolean;
    /** Paints the trigger as a field with an error. */
    hasError?: boolean;
    /** Adds the buttons that jump by a year. */
    showYearNavigation?: boolean;
    /** The language of the calendar. The reader's own by default. */
    locale?: DayPickerProps['locale'];
    /** The side of the trigger that the popover lines up with. */
    align?: 'start' | 'center' | 'end';
    'aria-label'?: string;
    'aria-labelledby'?: string;
    'aria-describedby'?: string;
    'aria-required'?: boolean;
    'aria-invalid'?: boolean;
}
