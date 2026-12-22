'use client';

/**
 * Record an absence for a person (Inflect Business P22.3). Sickness and its
 * fields are offered only to somebody who may read them. The command id is
 * kept while the same absence is sent again.
 */
import { useState } from 'react';
import { AsyncCombobox } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import type { AbsenceKind } from '@/lib/erp/hr/wire';
import { DayRangeFields, type DayRange } from '../_time/TimeBits';
import { awayReasonKey, hrTimePath, LEAVE_KINDS } from '../_time/time-ui';
import { useCommandIds, useEmploymentSearch, useHrSend, useHrTimeT } from '../_time/use-hr-time';

export function RecordAbsenceModal({ mayRecordSickness, onClose, onDone }: { mayRecordSickness: boolean; onClose: () => void; onDone: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const search = useEmploymentSearch();
    const commands = useCommandIds();
    const [employmentId, setEmploymentId] = useState<string | null>(null);
    const [absenceKind, setAbsenceKind] = useState<AbsenceKind>('PAID_LEAVE');
    const [range, setRange] = useState<DayRange>({ from: null, to: null });
    const [certificate, setCertificate] = useState('');
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const offered: readonly AbsenceKind[] = mayRecordSickness ? [...LEAVE_KINDS, 'SICKNESS'] : LEAVE_KINDS;
    const kinds = offered.map((value) => ({ value, label: t(awayReasonKey(value)) }));
    const sickness = absenceKind === 'SICKNESS';

    async function submit() {
        const { from, to } = range;
        if (!employmentId) return setError(t('erp.hrTime.need.person'));
        if (!from || !to || to < from) return setError(t('erp.hrTime.need.range'));
        const input = {
            employmentId,
            absenceKind,
            startsOn: from,
            endsOn: to,
            ...(sickness && certificate.trim() ? { medicalCertificateRef: certificate.trim() } : {}),
            ...(sickness && note.trim() ? { medicalNote: note.trim() } : {}),
        };
        setSaving(true);
        setError(null);
        const result = await send(hrTimePath.recordAbsence, { ...input, commandId: commands.idFor(input) }, t('erp.hrTime.absences.recordFailed'));
        setSaving(false);
        if (!result.ok) return setError(result.message);
        commands.done();
        onDone();
    }

    const title = t('erp.hrTime.absences.recordTitle');
    const description = t('erp.hrTime.absences.recordDescription');
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={title} description={description}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.hrTime.field.person')} required>
                        <AsyncCombobox
                            id="hr-absence-person"
                            value={employmentId}
                            onChange={(option) => setEmploymentId(option?.value ?? null)}
                            onSearch={search}
                            placeholder={t('erp.hrTime.common.choosePerson')}
                            searchPlaceholder={t('erp.hrTime.common.searchPeople')}
                            matchTriggerWidth
                        />
                    </FormField>
                    <FormField label={t('erp.hrTime.field.reason')} required>
                        <Combobox
                            id="hr-absence-kind"
                            hideSearch
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            options={kinds}
                            selected={kinds.find((option) => option.value === absenceKind) ?? null}
                            setSelected={(option) => option && setAbsenceKind(option.value as AbsenceKind)}
                            caret
                        />
                    </FormField>
                    <DayRangeFields idPrefix="hr-absence" value={range} onChange={setRange} />
                    {sickness && (
                        <>
                            <FormField label={t('erp.hrTime.medical.certificate')} description={t('erp.hrTime.medical.whoReads')}>
                                <Input id="hr-absence-certificate" autoComplete="off" value={certificate} onChange={(e) => setCertificate(e.target.value)} />
                            </FormField>
                            <FormField label={t('erp.hrTime.medical.note')}>
                                <Textarea id="hr-absence-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
                            </FormField>
                        </>
                    )}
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="hr-absence-submit">
                        {t('erp.hrTime.absences.recordConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
