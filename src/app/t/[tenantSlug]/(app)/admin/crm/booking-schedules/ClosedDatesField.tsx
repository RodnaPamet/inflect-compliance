'use client';

/**
 * The local days a schedule offers nothing (Inflect Business P08.3c): public
 * holidays, a closed office. Each day is read in the schedule's zone. A day
 * is added from the date picker and removed from the list.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { formatDate } from '@inflect/ui/lib/format-date';
import { CLOSED_DATES_MAX } from './booking-schedule-ui';

export function ClosedDatesField({
    dates,
    disabled,
    onChange,
}: {
    dates: string[];
    disabled: boolean;
    onChange: (next: string[]) => void;
}) {
    const t = useTranslations('modules');
    const [picked, setPicked] = useState<string | null>(null);
    const full = dates.length >= CLOSED_DATES_MAX;
    return (
        <div className="space-y-compact">
            <div className="flex flex-wrap items-center gap-compact">
                <DatePicker
                    id="crm-booking-schedule-closed-pick"
                    aria-label={t('crm.settings.bookingSchedules.closedHeading')}
                    className="w-56"
                    align="start"
                    clearable
                    disabled={disabled || full}
                    value={parseYMD(picked)}
                    onChange={(next) => setPicked(toYMD(next))}
                />
                <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus />}
                    disabled={disabled || full || !picked || dates.includes(picked)}
                    onClick={() => {
                        if (!picked) return;
                        onChange([...dates, picked].sort());
                        setPicked(null);
                    }}
                    id="crm-booking-schedule-closed-add"
                >
                    {t('crm.settings.bookingSchedules.closedAdd')}
                </Button>
            </div>
            {dates.length === 0 ? (
                <p className="text-sm text-content-muted">{t('crm.settings.bookingSchedules.closedNone')}</p>
            ) : (
                <ul className="flex flex-wrap gap-tight" id="crm-booking-schedule-closed">
                    {dates.map((d) => (
                        <ShadedRow as="li" key={d} padding="none" className="flex items-center gap-tight px-2 py-1 text-sm">
                            <span>{formatDate(d)}</span>
                            <Button
                                variant="ghost"
                                size="sm"
                                icon={<Trash2 />}
                                aria-label={t('crm.settings.bookingSchedules.closedRemove', { day: formatDate(d) })}
                                disabled={disabled}
                                onClick={() => onChange(dates.filter((x) => x !== d))}
                                id={`crm-booking-schedule-closed-remove-${d}`}
                            />
                        </ShadedRow>
                    ))}
                </ul>
            )}
        </div>
    );
}
