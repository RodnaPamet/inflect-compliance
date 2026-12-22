'use client';

/** Plan a person's shifts from the working time in their contract, at most 62 days at once (Inflect Business P22.3). */
import { useState } from 'react';
import { AsyncCombobox } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { addCalendarDays } from '@/lib/working-days';
import { DayRangeFields, type DayRange } from '../_time/TimeBits';
import { hrTimePath, monthRange } from '../_time/time-ui';
import { useCommandIds, useEmploymentSearch, useHrSend, useHrTimeT } from '../_time/use-hr-time';

const MAX_DAYS = 62;

export function PlanShiftsModal({ month, onClose, onDone }: { month: string; onClose: () => void; onDone: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const search = useEmploymentSearch();
    const commands = useCommandIds();
    const [employmentId, setEmploymentId] = useState<string | null>(null);
    const [range, setRange] = useState<DayRange>(() => monthRange(month));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit() {
        const { from, to } = range;
        if (!employmentId) return setError(t('erp.hrTime.need.person'));
        if (!from || !to || to < from) return setError(t('erp.hrTime.need.range'));
        if (to > addCalendarDays(from, MAX_DAYS - 1)) return setError(t('erp.hrTime.need.shorterPlan', { days: MAX_DAYS }));
        const input = { employmentId, from, to };
        setSaving(true);
        setError(null);
        const result = await send(hrTimePath.planShifts, { ...input, commandId: commands.idFor(input) }, t('erp.hrTime.shifts.planFailed'));
        setSaving(false);
        if (!result.ok) return setError(result.message);
        commands.done();
        onDone();
    }

    const title = t('erp.hrTime.shifts.planTitle');
    const description = t('erp.hrTime.shifts.planDescription');
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={title} description={description}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.hrTime.field.person')} required>
                        <AsyncCombobox
                            id="hr-plan-person"
                            value={employmentId}
                            onChange={(option) => setEmploymentId(option?.value ?? null)}
                            onSearch={search}
                            placeholder={t('erp.hrTime.common.choosePerson')}
                            searchPlaceholder={t('erp.hrTime.common.searchPeople')}
                            matchTriggerWidth
                        />
                    </FormField>
                    <DayRangeFields idPrefix="hr-plan" value={range} onChange={setRange} />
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="hr-plan-submit">
                        {t('erp.hrTime.shifts.planConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
