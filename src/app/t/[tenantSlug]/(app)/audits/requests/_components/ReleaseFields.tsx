'use client';

/**
 * A release date (Infleqt Audit 4Uj, #6453; owner decisions 136-142): the day
 * a draft opens by itself, and whether that opening emails the people asked.
 *
 * `ReleaseFields` is the two fields, shared by the request form and the
 * dialog; `ReleaseModal` is the dialog the request page and a bulk act on the
 * list open. The calendar offers tomorrow to a year ahead, the days the server
 * accepts (`releaseDayRefusal`); the server counts days in the deployment's
 * notification zone, so on the edge of a day it may still refuse, and says why.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { DatePicker } from '@/components/ui/date-picker';
import { FormField } from '@/components/ui/form-field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { addDays, dayAsDate, dayIn, RELEASE_HORIZON_DAYS } from '@/lib/audit-evidence-requests/release';

import { RequestDialog } from './RequestDialog';

export interface ReleaseValue {
    /** `YYYY-MM-DD`, or null while none is chosen. */
    on: string | null;
    notifyByEmail: boolean;
}

/** The calendar works in local time; a bound is the local midnight of the day. */
function calendarDay(day: string): Date {
    const d = dayAsDate(day);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** Tomorrow, in the browser's own zone. */
export function earliestReleaseDay(now = new Date()): string {
    return addDays(dayIn(now, Intl.DateTimeFormat().resolvedOptions().timeZone), 1);
}

export function ReleaseFields({
    idPrefix,
    value,
    onChange,
    clearable = false,
    hint,
}: {
    /** Under the date; the dialog's own when absent. */
    hint?: string;
    idPrefix: string;
    value: ReleaseValue;
    onChange: (next: ReleaseValue) => void;
    /** The form offers no date as an answer; the dialog asks for one. */
    clearable?: boolean;
}) {
    const t = useTranslations('audits');
    const earliest = earliestReleaseDay();
    return (
        <div className="space-y-default">
            <FormField label={t('evidenceRequests.release.dateLabel')} hint={hint ?? t('evidenceRequests.release.dateHint')}>
                <DatePicker
                    id={`${idPrefix}-on`}
                    value={value.on ? dayAsDate(value.on) : null}
                    onChange={(d) => onChange({ ...value, on: d ? d.toISOString().slice(0, 10) : null })}
                    fromDate={calendarDay(earliest)}
                    toDate={calendarDay(addDays(earliest, RELEASE_HORIZON_DAYS - 1))}
                    placeholder={t('evidenceRequests.release.datePlaceholder')}
                    clearable={clearable}
                />
            </FormField>
            {value.on && (
                <FormField label={t('evidenceRequests.release.emailLabel')}>
                    <RadioGroup
                        id={`${idPrefix}-email`}
                        value={value.notifyByEmail ? 'send' : 'skip'}
                        onValueChange={(v) => onChange({ ...value, notifyByEmail: v === 'send' })}
                        className="space-y-compact"
                    >
                        {(['send', 'skip'] as const).map((choice) => (
                            <label key={choice} className="flex cursor-pointer items-center gap-compact text-sm">
                                <RadioGroupItem value={choice} id={`${idPrefix}-email-${choice}`} />
                                <span className="text-content-default">{t(`evidenceRequests.release.email.${choice}`)}</span>
                            </label>
                        ))}
                    </RadioGroup>
                </FormField>
            )}
        </div>
    );
}

export function ReleaseModal({
    open,
    count,
    initial,
    busy,
    error,
    onSchedule,
    onClose,
}: {
    open: boolean;
    /** How many drafts this act schedules. */
    count: number;
    /** A draft's current release, when changing it. */
    initial?: { on: string; notifyByEmail: boolean } | null;
    busy?: boolean;
    error?: string;
    onSchedule: (release: { on: string; notifyByEmail: boolean }) => void;
    onClose: () => void;
}) {
    const t = useTranslations('audits');
    // The parent gives each opening its own `key`, so this starts from the
    // draft's release, or none, every time the dialog opens.
    const [value, setValue] = useState<ReleaseValue>({ on: initial?.on ?? null, notifyByEmail: initial?.notifyByEmail ?? true });
    return (
        <RequestDialog
            open={open}
            idPrefix="evidence-request-release"
            title={t('evidenceRequests.release.title')}
            body={t('evidenceRequests.release.body', { count })}
            error={error}
            busy={busy}
            onClose={onClose}
            fields={<ReleaseFields idPrefix="evidence-request-release" value={value} onChange={setValue} />}
            primary={{
                label: t('evidenceRequests.release.schedule'),
                id: 'evidence-request-release-confirm',
                disabled: !value.on,
                onClick: () => {
                    if (value.on) onSchedule({ on: value.on, notifyByEmail: value.notifyByEmail });
                },
            }}
        />
    );
}
