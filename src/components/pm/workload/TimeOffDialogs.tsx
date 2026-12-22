'use client';

/**
 * Adding and changing time off (Islestone module A21c; Islestone's
 * `components/workload/TimeOffDialogs.tsx`, sub-phase 3.5, same licensor; its
 * owner decisions 286 to 288 and 303).
 *
 *   - `AddTimeOffDialog`: from and to, the type (Vacation, Sick, Other), whole
 *     days or hours off each day (typed through the estimate's one parser),
 *     then a preview of the working days it fills, each removable before
 *     saving; the dates that already hold time off are named as replaced. One
 *     batch write, carrying each replaced date's version.
 *   - `EditTimeOffDialog`: one date's hours and type, changed in place under
 *     its version, or removed through the undo toast.
 *
 * Only someone who may write the person's time off sees these (the person, or
 * a holder of `pm_workload.manage`), and the type is theirs to see (decision
 * 287).
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { dayLabel } from '@/components/pm/time/time-format';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { addDays } from '@/lib/pm/time/week';
import { parseDuration } from '@/lib/pm/work-items/estimate';
import { TIME_OFF_TYPES, WORKLOAD_LIMITS, type TimeOffType } from '@/lib/pm/workload/time-off';
import type { TimeOffDayData } from '@/lib/pm/workload/types';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useHoursText } from './use-hours-text';
import { useTimeOff, useTimeOffWrites } from './use-time-off';
import { workingDatesIn } from './workload-model';

type Extent = 'whole' | 'hours';

/** What the hours field holds until something is typed: half of an eight-hour day. */
const HALF_DAY_MINUTES = 240;

/** Minutes off a day from the form (`null`: the whole day), or `invalid` when the hours are not 1 minute to 23h 59m. */
function minutesOf(extent: Extent, hours: string): number | null | 'invalid' {
    if (extent === 'whole') return null;
    const m = parseDuration(hours);
    return m === null || m < 1 || m > WORKLOAD_LIMITS.timeOffMinutesMax ? 'invalid' : m;
}

function TypeChoice({ idPrefix, value, onChange }: { idPrefix: string; value: TimeOffType; onChange: (t: TimeOffType) => void }) {
    const tType = useTranslations('modules.pm.workload');
    return (
        <div className="space-y-tight">
            <Label id={`${idPrefix}-type-label`}>{tType('dialog.type')}</Label>
            <RadioGroup
                value={value}
                onValueChange={(v) => onChange(v as TimeOffType)}
                className="flex flex-wrap gap-default"
                aria-labelledby={`${idPrefix}-type-label`}
                aria-describedby={`${idPrefix}-type-note`}
            >
                {TIME_OFF_TYPES.map((code) => (
                    <div key={code} className="flex items-center gap-tight">
                        <RadioGroupItem id={`${idPrefix}-type-${code}`} value={code} />
                        <Label htmlFor={`${idPrefix}-type-${code}`}>{tType(`timeOff.type.${code}`)}</Label>
                    </div>
                ))}
            </RadioGroup>
            <p id={`${idPrefix}-type-note`} className="text-xs text-content-muted">
                {tType('dialog.typeNote')}
            </p>
        </div>
    );
}

function ExtentChoice({ idPrefix, extent, hours, onExtent, onHours }: { idPrefix: string; extent: Extent; hours: string; onExtent: (e: Extent) => void; onHours: (h: string) => void }) {
    const tExtent = useTranslations('modules.pm.workload.dialog');
    return (
        <div className="space-y-tight">
            <Label id={`${idPrefix}-extent-label`}>{tExtent('extent')}</Label>
            <RadioGroup value={extent} onValueChange={(v) => onExtent(v as Extent)} className="flex flex-wrap gap-default" aria-labelledby={`${idPrefix}-extent-label`}>
                <div className="flex items-center gap-tight">
                    <RadioGroupItem id={`${idPrefix}-whole`} value="whole" />
                    <Label htmlFor={`${idPrefix}-whole`}>{tExtent('whole')}</Label>
                </div>
                <div className="flex items-center gap-tight">
                    <RadioGroupItem id={`${idPrefix}-hours-choice`} value="hours" />
                    <Label htmlFor={`${idPrefix}-hours-choice`}>{tExtent('hoursChoice')}</Label>
                </div>
            </RadioGroup>
            {extent === 'hours' && (
                <FormField label={tExtent('hours')} description={tExtent('hoursHint')}>
                    <Input id={`${idPrefix}-hours`} value={hours} onChange={(e) => onHours(e.target.value)} autoComplete="off" />
                </FormField>
            )}
        </div>
    );
}

export function AddTimeOffDialog({
    onClose,
    userId,
    initialFrom,
}: {
    onClose: () => void;
    /** Another member's (a holder of `pm_workload.manage`); one's own when absent. */
    userId?: string;
    initialFrom: string;
}) {
    const tAdd = useTranslations('modules.pm.workload.dialog');
    const hoursText = useHoursText();
    const [from, setFrom] = useState(initialFrom);
    const [to, setTo] = useState(initialFrom);
    const [type, setType] = useState<TimeOffType>('VACATION');
    const [extent, setExtent] = useState<Extent>('whole');
    const [hours, setHours] = useState(hoursText(HALF_DAY_MINUTES));
    const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
    const writes = useTimeOffWrites(userId);

    const rangeOk = from !== '' && to !== '' && from <= to && to <= addDays(from, WORKLOAD_LIMITS.timeOffReadDays - 1);
    const { data: existing, error } = useTimeOff(rangeOk ? { from, to } : null, userId);
    const byDay = new Map((existing?.days ?? []).map((d) => [d.day, d] as const));
    const dates = existing ? workingDatesIn(from, to, existing.calendar.workingWeekdays, existing.calendar.holidays, WORKLOAD_LIMITS.timeOffDaysPerWrite) : [];
    const chosen = dates.filter((d) => !dropped.has(d));
    const replaced = chosen.filter((d) => byDay.has(d));

    const pick = (set: (ymd: string) => void) => (d: Date | null | undefined) => {
        set(toYMD(d) ?? '');
        setDropped(new Set());
    };
    const toggle = (d: string) =>
        setDropped((prev) => {
            const next = new Set(prev);
            if (!next.delete(d)) next.add(d);
            return next;
        });

    const submit = async (): Promise<string | null> => {
        if (!rangeOk) return tAdd('pickRange');
        const minutes = minutesOf(extent, hours);
        if (minutes === 'invalid') return tAdd('invalidHours');
        if (chosen.length === 0) return tAdd('previewNone');
        return writes.setDays(chosen.map((day) => ({ day, minutes, type, version: byDay.get(day)?.version })));
    };

    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={tAdd('title')}
            description={tAdd('description')}
            submitLabel={tAdd('save')}
            onSubmit={submit}
            // The dates' versions are what the write replaces: nothing is sent before they are read.
            submitDisabled={rangeOk && !existing}
        >
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <FormField label={tAdd('from')}>
                    <DatePicker id="pm-time-off-from" value={parseYMD(from)} onChange={pick(setFrom)} />
                </FormField>
                <FormField label={tAdd('to')}>
                    <DatePicker id="pm-time-off-to" value={parseYMD(to)} onChange={pick(setTo)} />
                </FormField>
            </div>
            <TypeChoice idPrefix="pm-time-off-add" value={type} onChange={setType} />
            <ExtentChoice idPrefix="pm-time-off-add" extent={extent} hours={hours} onExtent={setExtent} onHours={setHours} />
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {tAdd('loadFailed')}
                </p>
            )}
            <section aria-labelledby="pm-time-off-preview-heading" className="space-y-tight">
                <Heading level={3} id="pm-time-off-preview-heading">
                    {chosen.length === 0 ? tAdd('previewEmpty') : tAdd('preview', { count: chosen.length })}
                </Heading>
                {existing && dates.length === 0 && <p className="text-sm text-content-muted">{tAdd('previewNone')}</p>}
                {replaced.length > 0 && <p className="text-sm text-content-muted">{tAdd('replaces', { count: replaced.length })}</p>}
                <ul className="max-h-48 space-y-tight overflow-y-auto text-sm" data-testid="pm-time-off-preview">
                    {dates.map((d) => {
                        const kept = !dropped.has(d);
                        const old = byDay.get(d);
                        return (
                            <li key={d} className="flex items-center justify-between gap-tight">
                                <span className={kept ? undefined : 'text-content-muted line-through'}>
                                    {dayLabel(d)}{' '}
                                    {old && <span className="text-xs text-content-muted">{tAdd('replacesDay', { value: old.minutes === null ? tAdd('wholeDay') : hoursText(old.minutes) })}</span>}
                                </span>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    text={kept ? tAdd('removeDate') : tAdd('keepDate')}
                                    aria-label={tAdd(kept ? 'removeDateNamed' : 'keepDateNamed', { date: dayLabel(d) })}
                                    onClick={() => toggle(d)}
                                />
                            </li>
                        );
                    })}
                </ul>
            </section>
        </SettingsFormModal>
    );
}

export function EditTimeOffDialog({ onClose, userId, day }: { onClose: () => void; userId?: string; day: TimeOffDayData }) {
    const tEdit = useTranslations('modules.pm.workload.dialog');
    const hoursText = useHoursText();
    const [type, setType] = useState<TimeOffType>(day.type ?? 'OTHER');
    const [extent, setExtent] = useState<Extent>(day.minutes === null ? 'whole' : 'hours');
    const [hours, setHours] = useState(hoursText(day.minutes ?? HALF_DAY_MINUTES));
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const writes = useTimeOffWrites(userId);
    const title = tEdit('editTitle', { date: dayLabel(day.day) });

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        const minutes = minutesOf(extent, hours);
        if (minutes === 'invalid') return setError(tEdit('invalidHours'));
        setSaving(true);
        const refusal = await writes.setDays([{ day: day.day, minutes, type, version: day.version }]);
        setSaving(false);
        if (refusal) return setError(refusal);
        onClose();
    };

    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!(typeof v === 'function' ? v(true) : v)) onClose();
            }}
            title={title}
            onClose={onClose}
        >
            <Modal.Header title={title} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <div className="space-y-default">
                        <TypeChoice idPrefix="pm-time-off-edit" value={type} onChange={setType} />
                        <ExtentChoice idPrefix="pm-time-off-edit" extent={extent} hours={hours} onExtent={setExtent} onHours={setHours} />
                        {error && (
                            <p role="alert" className="text-sm text-content-error">
                                {error}
                            </p>
                        )}
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button
                            type="button"
                            variant="ghost"
                            text={tEdit('remove')}
                            onClick={() => {
                                writes.removeDays([{ day: day.day, version: day.version }]);
                                onClose();
                            }}
                        />
                        <Button type="button" variant="secondary" text={tEdit('cancel')} onClick={onClose} />
                        <Button id="pm-time-off-edit-save" type="submit" variant="primary" text={tEdit('save')} loading={saving} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
