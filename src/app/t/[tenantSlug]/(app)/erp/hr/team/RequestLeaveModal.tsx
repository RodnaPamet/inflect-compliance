'use client';

/**
 * Ask for leave for oneself (Inflect Business P22.3). The command id is kept
 * while the same request is sent again, so a lost answer never asks twice.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import type { LeaveRequestInput } from '@/lib/erp/hr/wire';
import { DayRangeFields, type DayRange } from '../_time/TimeBits';
import { awayReasonKey, hrTimePath, LEAVE_KINDS } from '../_time/time-ui';
import { useCommandIds, useHrSend, useHrTimeT } from '../_time/use-hr-time';

type LeaveKind = LeaveRequestInput['absenceKind'];

export function RequestLeaveModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const commands = useCommandIds();
    const [absenceKind, setAbsenceKind] = useState<LeaveKind>('PAID_LEAVE');
    const [range, setRange] = useState<DayRange>({ from: null, to: null });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const kinds = LEAVE_KINDS.map((value) => ({ value, label: t(awayReasonKey(value)) }));

    async function submit() {
        const { from, to } = range;
        if (!from || !to || to < from) return setError(t('erp.hrTime.need.range'));
        const input = { absenceKind, startsOn: from, endsOn: to };
        const body: LeaveRequestInput = { ...input, commandId: commands.idFor(input) };
        setSaving(true);
        setError(null);
        const result = await send(hrTimePath.myLeave, body, t('erp.hrTime.team.requestFailed'));
        setSaving(false);
        if (!result.ok) return setError(result.message);
        commands.done();
        onDone();
    }

    const title = t('erp.hrTime.team.requestTitle');
    const description = t('erp.hrTime.team.requestDescription');
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={title} description={description}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.hrTime.field.leaveKind')} required>
                        <Combobox
                            id="hr-leave-kind"
                            hideSearch
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            options={kinds}
                            selected={kinds.find((option) => option.value === absenceKind) ?? null}
                            setSelected={(option) => option && setAbsenceKind(option.value as LeaveKind)}
                            caret
                        />
                    </FormField>
                    <DayRangeFields idPrefix="hr-leave" value={range} onChange={setRange} />
                    {error && (
                        <p className="text-sm text-content-error" role="alert">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.hrTime.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="hr-leave-submit">
                        {t('erp.hrTime.team.requestConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
