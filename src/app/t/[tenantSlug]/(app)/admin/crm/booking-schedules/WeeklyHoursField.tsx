'use client';

/**
 * A schedule's weekly hours (Inflect Business P08.3c): for each weekday, up
 * to three ranges in the host's zone, `HH:MM` to `HH:MM` (`24:00` is the
 * day's end). A weekday with no range is closed. The form checks the ranges
 * before anything is sent; the server checks them again.
 */
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DAY_WINDOWS_MAX, WEEKDAYS, type ScheduleForm, type Weekday, type WindowDraft } from './booking-schedule-ui';

export function WeeklyHoursField({
    hours,
    disabled,
    onChange,
}: {
    hours: ScheduleForm['hours'];
    disabled: boolean;
    onChange: (next: ScheduleForm['hours']) => void;
}) {
    const t = useTranslations('modules');
    const setDay = (weekday: Weekday, windows: WindowDraft[]) => onChange({ ...hours, [weekday]: windows });
    return (
        <ul className="space-y-compact" id="crm-booking-schedule-hours">
            {WEEKDAYS.map((weekday) => {
                const day = t(`crm.settings.bookingSchedules.weekday.${weekday}` as Parameters<typeof t>[0]);
                const windows = hours[weekday];
                return (
                    <li key={weekday} className="flex flex-wrap items-start gap-compact">
                        <span className="w-28 pt-2 text-sm font-medium text-content-default">{day}</span>
                        <div className="min-w-0 flex-1 space-y-tight">
                            {windows.length === 0 && <p className="pt-2 text-sm text-content-muted">{t('crm.settings.bookingSchedules.closedDay')}</p>}
                            {windows.map((w, i) => (
                                <div key={i} className="flex flex-wrap items-center gap-tight">
                                    <Input
                                        id={`crm-booking-schedule-hours-${weekday}-${i}-start`}
                                        aria-label={t('crm.settings.bookingSchedules.rangeStart', { day })}
                                        className="w-24"
                                        value={w.start}
                                        placeholder="09:00"
                                        maxLength={5}
                                        inputMode="numeric"
                                        disabled={disabled}
                                        onChange={(e) => setDay(weekday, windows.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))}
                                    />
                                    <span className="text-sm text-content-muted" aria-hidden="true">
                                        –
                                    </span>
                                    <Input
                                        id={`crm-booking-schedule-hours-${weekday}-${i}-end`}
                                        aria-label={t('crm.settings.bookingSchedules.rangeEnd', { day })}
                                        className="w-24"
                                        value={w.end}
                                        placeholder="17:00"
                                        maxLength={5}
                                        inputMode="numeric"
                                        disabled={disabled}
                                        onChange={(e) => setDay(weekday, windows.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))}
                                    />
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        icon={<Trash2 />}
                                        aria-label={t('crm.settings.bookingSchedules.removeRange', { day })}
                                        disabled={disabled}
                                        onClick={() => setDay(weekday, windows.filter((_, j) => j !== i))}
                                        id={`crm-booking-schedule-hours-${weekday}-${i}-remove`}
                                    />
                                </div>
                            ))}
                        </div>
                        {windows.length < DAY_WINDOWS_MAX && (
                            <Button
                                variant="ghost"
                                size="sm"
                                icon={<Plus />}
                                aria-label={t('crm.settings.bookingSchedules.addRangeLabel', { day })}
                                disabled={disabled}
                                onClick={() => {
                                    const last = windows[windows.length - 1];
                                    setDay(weekday, [...windows, last ? { start: last.end, end: last.end } : { start: '09:00', end: '17:00' }]);
                                }}
                                id={`crm-booking-schedule-hours-${weekday}-add`}
                            >
                                {t('crm.settings.bookingSchedules.addRange')}
                            </Button>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
