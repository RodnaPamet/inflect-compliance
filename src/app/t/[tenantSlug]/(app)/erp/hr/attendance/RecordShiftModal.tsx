'use client';

/**
 * Record one shift by hand (Inflect Business P22.3), or, given a planned
 * shift, the times really worked in place of it. An end earlier than the
 * start is the next morning. The command id is kept while the same shift is
 * sent again, so a lost answer never records it twice.
 */
import { useState } from 'react';
import { AsyncCombobox } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { ShiftKind, ShiftView } from '@/lib/erp/hr/wire';
import { FormProblem } from '../_time/TimeBits';
import { hrTimePath, localTimes, minuteOf, SHIFT_KINDS } from '../_time/time-ui';
import { useCommandIds, useEmploymentSearch, useHrSend, useHrTimeT } from '../_time/use-hr-time';

const DAY = 24 * 60;

interface Props {
    today: string;
    /** The planned shift this confirms: its person and day stay as planned. */
    planned?: ShiftView;
    onClose: () => void;
    onDone: () => void;
}

export function RecordShiftModal({ today, planned, onClose, onDone }: Props) {
    const t = useHrTimeT();
    const send = useHrSend();
    const search = useEmploymentSearch();
    const commands = useCommandIds();
    const [times] = useState(() => (planned ? localTimes(planned) : { start: '09:00', end: '18:00' }));
    const [employmentId, setEmploymentId] = useState<string | null>(planned?.employmentId ?? null);
    const [shiftKind, setShiftKind] = useState<ShiftKind>('WORKED');
    const [workedOn, setWorkedOn] = useState<string | null>(planned?.workedOn ?? today);
    const [start, setStart] = useState(times.start);
    const [end, setEnd] = useState(times.end);
    const [breakMinutes, setBreakMinutes] = useState(String(planned?.breakMinutes ?? 60));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const kinds = SHIFT_KINDS.map((value) => ({ value, label: t(`erp.hrTime.shiftKind.${value}`) }));
    const startMinute = minuteOf(start);
    const endOfDay = minuteOf(end);
    const overnight = startMinute !== null && endOfDay !== null && endOfDay <= startMinute;

    async function submit() {
        const rest = Number(breakMinutes || '0');
        if (!employmentId) return setError(t('erp.hrTime.need.person'));
        if (!workedOn) return setError(t('erp.hrTime.need.day'));
        if (startMinute === null || endOfDay === null) return setError(t('erp.hrTime.need.times'));
        if (!Number.isInteger(rest) || rest < 0) return setError(t('erp.hrTime.need.break'));
        const input = { employmentId, shiftKind, workedOn, startMinute, endMinute: overnight ? endOfDay + DAY : endOfDay, breakMinutes: rest, ...(planned && { plannedShiftId: planned.id }) };
        setSaving(true);
        setError(null);
        const result = await send(hrTimePath.recordShift, { ...input, commandId: commands.idFor(input) }, t('erp.hrTime.shifts.recordFailed'));
        setSaving(false);
        if (!result.ok) return setError(result.message);
        commands.done();
        onDone();
    }

    const title = t(planned ? 'erp.hrTime.shifts.correctTitle' : 'erp.hrTime.shifts.recordTitle');
    const description = planned
        ? t('erp.hrTime.shifts.correctDescription', { person: planned.employeeName ?? planned.employmentNumber, day: formatDate(planned.workedOn) })
        : t('erp.hrTime.shifts.recordDescription');
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={title} description={description}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    {!planned && (
                        <>
                            <FormField label={t('erp.hrTime.field.person')} required>
                                <AsyncCombobox
                                    id="hr-shift-person"
                                    value={employmentId}
                                    onChange={(option) => setEmploymentId(option?.value ?? null)}
                                    onSearch={search}
                                    placeholder={t('erp.hrTime.common.choosePerson')}
                                    searchPlaceholder={t('erp.hrTime.common.searchPeople')}
                                    matchTriggerWidth
                                />
                            </FormField>
                            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                <FormField label={t('erp.hrTime.field.shiftKind')} required>
                                    <Combobox
                                        id="hr-shift-kind"
                                        hideSearch
                                        matchTriggerWidth
                                        buttonProps={{ className: 'w-full' }}
                                        options={kinds}
                                        selected={kinds.find((option) => option.value === shiftKind) ?? null}
                                        setSelected={(option) => option && setShiftKind(option.value as ShiftKind)}
                                        caret
                                    />
                                </FormField>
                                <FormField label={t('erp.hrTime.field.day')} required>
                                    <DatePicker id="hr-shift-day" className="w-full" align="start" value={parseYMD(workedOn)} onChange={(next) => setWorkedOn(toYMD(next))} />
                                </FormField>
                            </div>
                        </>
                    )}
                    <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                        <FormField label={t('erp.hrTime.field.start')} required>
                            <Input id="hr-shift-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
                        </FormField>
                        <FormField label={t('erp.hrTime.field.end')} description={overnight ? t('erp.hrTime.shifts.nextDay') : undefined} required>
                            <Input id="hr-shift-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
                        </FormField>
                        <FormField label={t('erp.hrTime.field.breakMinutes')}>
                            <Input id="hr-shift-break" inputMode="numeric" value={breakMinutes} onChange={(e) => setBreakMinutes(e.target.value)} />
                        </FormField>
                    </div>
                    <FormProblem text={error} />
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.hrTime.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="hr-shift-submit">
                        {t(planned ? 'erp.hrTime.shifts.confirm' : 'erp.hrTime.shifts.recordConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
