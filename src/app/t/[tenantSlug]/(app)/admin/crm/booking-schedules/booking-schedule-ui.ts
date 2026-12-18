/**
 * Pure helpers for CRM's booking schedules page (Inflect Business P08.3c):
 * the wire shape the schedule routes answer, the form a schedule is edited
 * in and the bodies the routes take. A schedule's rules are checked here as
 * the server checks them, so a refusal names the field before anything is
 * sent; the server checks them again. No React, so each is unit-tested
 * alone.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmBookingScheduleView } from '@/app-layer/usecases/crm/booking-schedules';
import type { Wire } from '@/lib/crm/accounting/screens';

export type ScheduleWire = Wire<CrmBookingScheduleView>;
export type ScheduleStatusValue = ScheduleWire['status'];

export const SCHEDULES_PATH = '/admin/crm/booking-schedules';
/** The list the page reads: paused and archived schedules too. */
export const SCHEDULES_LIST_PATH = `${SCHEDULES_PATH}?includeInactive=true`;

export function schedulePath(scheduleId: string): string {
    return `${SCHEDULES_PATH}/${encodeURIComponent(scheduleId)}`;
}

/** The server's limits (`CRM_BOOKING_SCHEDULE_NUMBERS`, `…_LABEL_MAX`, `BOOKING_WEEKLY_WINDOWS_MAX`, `BOOKING_CLOSED_DATES_MAX`); a unit test holds them equal. */
export const SCHEDULE_NUMBERS = {
    durationMinutes: { min: 5, max: 480, step: 5 },
    slotStepMinutes: { min: 5, max: 240, step: 5 },
    bufferBeforeMinutes: { min: 0, max: 240, step: 1 },
    bufferAfterMinutes: { min: 0, max: 240, step: 1 },
    minimumNoticeMinutes: { min: 0, max: 43_200, step: 1 },
    horizonDays: { min: 1, max: 90, step: 1 },
    holdMinutes: { min: 15, max: 10_080, step: 1 },
} as const;
export type ScheduleNumberField = keyof typeof SCHEDULE_NUMBERS;
export const SCHEDULE_NUMBER_FIELDS = Object.keys(SCHEDULE_NUMBERS) as ScheduleNumberField[];
export const SCHEDULE_LABEL_MAX = 80;
export const WEEKLY_WINDOWS_MAX = 21;
export const CLOSED_DATES_MAX = 366;
/** The windows one weekday offers in the form; the server takes up to 21 a week. */
export const DAY_WINDOWS_MAX = 3;

/** Monday 1 to Sunday 7, as the server stores a weekday. */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const SCHEDULE_STATUS_VARIANT: Record<ScheduleStatusValue, StatusBadgeVariant> = {
    ACTIVE: 'success',
    PAUSED: 'warning',
    RETIRED: 'neutral',
};

/** The zone a new schedule starts in. */
export const DEFAULT_SCHEDULE_ZONE = 'Europe/Sofia';

/** Minutes past midnight as `HH:MM`; 1440 reads `24:00`, the day's end. */
export function minutesToClock(minute: number): string {
    return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/** `HH:MM` as minutes past midnight; `24:00` only where `allowDayEnd`. Anything else is null. */
export function clockToMinutes(text: string, allowDayEnd = false): number | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
    if (!m) return null;
    const hour = Number(m[1]);
    const minute = Number(m[2]);
    if (minute > 59) return null;
    if (hour === 24 && minute === 0 && allowDayEnd) return 1440;
    if (hour > 23) return null;
    return hour * 60 + minute;
}

export interface WindowDraft {
    start: string;
    end: string;
}

export interface ScheduleForm {
    scheduleLabel: string;
    connectionId: string | null;
    hostUserId: string | null;
    timeZone: string;
    numbers: Record<ScheduleNumberField, string>;
    hours: Record<Weekday, WindowDraft[]>;
    closedDates: string[];
}

const NEW_SCHEDULE_NUMBERS: Record<ScheduleNumberField, number> = {
    durationMinutes: 30,
    slotStepMinutes: 30,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    minimumNoticeMinutes: 240,
    horizonDays: 30,
    holdMinutes: 1440,
};

function emptyHours(): Record<Weekday, WindowDraft[]> {
    return { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] };
}

/** A new schedule: weekdays 09:00 to 17:00 in Sofia, half-hour meetings, a day to confirm. */
export function newScheduleForm(): ScheduleForm {
    const hours = emptyHours();
    for (const day of [1, 2, 3, 4, 5] as const) hours[day] = [{ start: '09:00', end: '17:00' }];
    return {
        scheduleLabel: '',
        connectionId: null,
        hostUserId: null,
        timeZone: DEFAULT_SCHEDULE_ZONE,
        numbers: Object.fromEntries(SCHEDULE_NUMBER_FIELDS.map((f) => [f, String(NEW_SCHEDULE_NUMBERS[f])])) as Record<ScheduleNumberField, string>,
        hours,
        closedDates: [],
    };
}

/** The form for an existing schedule, as stored. */
export function scheduleFormOf(schedule: ScheduleWire): ScheduleForm {
    const hours = emptyHours();
    const sorted = [...schedule.weeklyHours].sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute);
    for (const w of sorted) {
        if ((WEEKDAYS as readonly number[]).includes(w.weekday)) {
            hours[w.weekday as Weekday].push({ start: minutesToClock(w.startMinute), end: minutesToClock(w.endMinute) });
        }
    }
    return {
        scheduleLabel: schedule.scheduleLabel,
        connectionId: schedule.connectionId,
        hostUserId: schedule.hostUserId,
        timeZone: schedule.timeZone,
        numbers: Object.fromEntries(SCHEDULE_NUMBER_FIELDS.map((f) => [f, String(schedule[f])])) as Record<ScheduleNumberField, string>,
        hours,
        closedDates: [...schedule.closedDates].sort(),
    };
}

export interface ScheduleRules {
    scheduleLabel: string;
    timeZone: string;
    numbers: Record<ScheduleNumberField, number>;
    weeklyHours: Array<{ weekday: number; startMinute: number; endMinute: number }>;
    closedDates: string[];
}

/** What the form names wrongly: the field, and for a number its bounds, for a window its weekday. */
export type ScheduleFormProblem =
    | { field: 'scheduleLabel' }
    | { field: 'connectionId' }
    | { field: 'hostUserId' }
    | { field: 'timeZone' }
    | { field: 'number'; number: ScheduleNumberField; min: number; max: number; step: number }
    | { field: 'hours'; problem: 'NONE' | 'TOO_MANY' }
    | { field: 'window'; weekday: Weekday; problem: 'TIME' | 'ORDER' | 'OVERLAP' }
    | { field: 'closedDates' };

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a zone is one the runtime knows. */
export function isKnownZone(zone: string): boolean {
    if (!zone) return false;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

/** The form's rules, checked as the server checks them, or the first thing wrong with them. */
export function scheduleRulesOf(form: ScheduleForm): { ok: true; rules: ScheduleRules } | { ok: false; problem: ScheduleFormProblem } {
    const scheduleLabel = form.scheduleLabel.trim();
    if (!scheduleLabel || scheduleLabel.length > SCHEDULE_LABEL_MAX) return { ok: false, problem: { field: 'scheduleLabel' } };
    if (!isKnownZone(form.timeZone)) return { ok: false, problem: { field: 'timeZone' } };
    const numbers = {} as Record<ScheduleNumberField, number>;
    for (const field of SCHEDULE_NUMBER_FIELDS) {
        const bound = SCHEDULE_NUMBERS[field];
        const text = form.numbers[field].trim();
        const n = /^\d{1,6}$/.test(text) ? Number(text) : NaN;
        if (!Number.isInteger(n) || n < bound.min || n > bound.max || n % bound.step !== 0) {
            return { ok: false, problem: { field: 'number', number: field, ...bound } };
        }
        numbers[field] = n;
    }
    const weeklyHours: ScheduleRules['weeklyHours'] = [];
    for (const weekday of WEEKDAYS) {
        const windows: Array<{ startMinute: number; endMinute: number }> = [];
        for (const w of form.hours[weekday]) {
            const startMinute = clockToMinutes(w.start);
            const endMinute = clockToMinutes(w.end, true);
            if (startMinute === null || endMinute === null || startMinute % 5 !== 0 || endMinute % 5 !== 0) {
                return { ok: false, problem: { field: 'window', weekday, problem: 'TIME' } };
            }
            if (startMinute >= endMinute) return { ok: false, problem: { field: 'window', weekday, problem: 'ORDER' } };
            windows.push({ startMinute, endMinute });
        }
        windows.sort((a, b) => a.startMinute - b.startMinute);
        for (let i = 1; i < windows.length; i += 1) {
            if (windows[i].startMinute < windows[i - 1].endMinute) return { ok: false, problem: { field: 'window', weekday, problem: 'OVERLAP' } };
        }
        for (const w of windows) weeklyHours.push({ weekday, ...w });
    }
    if (weeklyHours.length === 0) return { ok: false, problem: { field: 'hours', problem: 'NONE' } };
    if (weeklyHours.length > WEEKLY_WINDOWS_MAX) return { ok: false, problem: { field: 'hours', problem: 'TOO_MANY' } };
    const closedDates = [...new Set(form.closedDates)].sort();
    if (closedDates.length > CLOSED_DATES_MAX || closedDates.some((d) => !LOCAL_DATE.test(d))) return { ok: false, problem: { field: 'closedDates' } };
    return { ok: true, rules: { scheduleLabel, timeZone: form.timeZone, numbers, weeklyHours, closedDates } };
}

/** The body that adds a schedule; its calendar and host are chosen once. */
export function createScheduleBody(form: ScheduleForm): { ok: true; body: Record<string, unknown> } | { ok: false; problem: ScheduleFormProblem } {
    const checked = scheduleRulesOf(form);
    if (!checked.ok) return checked;
    if (!form.connectionId) return { ok: false, problem: { field: 'connectionId' } };
    if (!form.hostUserId) return { ok: false, problem: { field: 'hostUserId' } };
    const { rules } = checked;
    return {
        ok: true,
        body: {
            connectionId: form.connectionId,
            hostUserId: form.hostUserId,
            scheduleLabel: rules.scheduleLabel,
            timeZone: rules.timeZone,
            ...rules.numbers,
            weeklyHours: rules.weeklyHours,
            closedDates: rules.closedDates,
        },
    };
}

const windowsKey = (ws: ReadonlyArray<{ weekday: number; startMinute: number; endMinute: number }>) =>
    [...ws]
        .sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute)
        .map((w) => `${w.weekday}:${w.startMinute}-${w.endMinute}`)
        .join(',');

/**
 * The body that changes a schedule: only what differs from the schedule as
 * read, with the version read. Null when nothing differs.
 */
export function scheduleChangeBody(
    schedule: ScheduleWire,
    form: ScheduleForm,
): { ok: true; body: Record<string, unknown> | null } | { ok: false; problem: ScheduleFormProblem } {
    const checked = scheduleRulesOf(form);
    if (!checked.ok) return checked;
    const { rules } = checked;
    const changes: Record<string, unknown> = {};
    if (rules.scheduleLabel !== schedule.scheduleLabel) changes.scheduleLabel = rules.scheduleLabel;
    if (rules.timeZone !== schedule.timeZone) changes.timeZone = rules.timeZone;
    for (const field of SCHEDULE_NUMBER_FIELDS) if (rules.numbers[field] !== schedule[field]) changes[field] = rules.numbers[field];
    if (windowsKey(rules.weeklyHours) !== windowsKey(schedule.weeklyHours)) changes.weeklyHours = rules.weeklyHours;
    if (rules.closedDates.join(',') !== [...schedule.closedDates].sort().join(',')) changes.closedDates = rules.closedDates;
    return { ok: true, body: Object.keys(changes).length === 0 ? null : { expectedVersion: schedule.version, ...changes } };
}

/** The body that moves a schedule to another status, with the version read. */
export function scheduleStatusBody(schedule: Pick<ScheduleWire, 'version'>, status: ScheduleStatusValue): Record<string, unknown> {
    return { expectedVersion: schedule.version, status };
}

/** A week's windows by weekday as `HH:MM–HH:MM`, for the list: weekdays without hours are left out. */
export function weekSummary(schedule: Pick<ScheduleWire, 'weeklyHours'>): Array<{ weekday: Weekday; ranges: string }> {
    const out: Array<{ weekday: Weekday; ranges: string }> = [];
    for (const weekday of WEEKDAYS) {
        const ws = schedule.weeklyHours.filter((w) => w.weekday === weekday).sort((a, b) => a.startMinute - b.startMinute);
        if (ws.length > 0) out.push({ weekday, ranges: ws.map((w) => `${minutesToClock(w.startMinute)}–${minutesToClock(w.endMinute)}`).join(', ') });
    }
    return out;
}

/** The time zones the browser knows, the schedule's own first if the browser does not list it. */
export function zoneOptions(current: string): string[] {
    let zones: string[] = [];
    try {
        zones = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
    } catch {
        zones = [];
    }
    if (zones.length === 0) zones = [DEFAULT_SCHEDULE_ZONE, 'UTC'];
    return current && !zones.includes(current) ? [current, ...zones] : zones;
}
