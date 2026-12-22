'use client';

/** Reopen an approved month (Inflect Business P22.3): why, against the version on screen. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import type { ReopenCause } from '@/lib/erp/hr/wire';
import { ERP_STALE, hrTimePath, REOPEN_CAUSES } from '../_time/time-ui';
import { useHrSend, useHrTimeT } from '../_time/use-hr-time';

export function ReopenMonthModal({
    month,
    version,
    onClose,
    onStale,
    onDone,
}: {
    month: string;
    version: number;
    onClose: () => void;
    /** The month changed since it was read: the page reads it again. */
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useHrTimeT();
    const send = useHrSend();
    const [cause, setCause] = useState<ReopenCause | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const causes = REOPEN_CAUSES.map((value) => ({ value, label: t(`erp.hrTime.month.cause.${value}`) }));

    async function submit() {
        if (!cause) return setError(t('erp.hrTime.need.cause'));
        setSaving(true);
        setError(null);
        const result = await send(hrTimePath.reopenMonth(month), { expectedVersion: version, reopenCause: cause }, t('erp.hrTime.month.reopenFailed'));
        setSaving(false);
        if (result.ok) return onDone();
        if (result.reason === ERP_STALE) onStale();
        setError(result.reason === ERP_STALE ? t('erp.hrTime.common.stale') : result.message);
    }

    const title = t('erp.hrTime.month.reopenTitle', { month: formatMonthYear(`${month}-01`) });
    const description = t('erp.hrTime.month.reopenDescription');
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={title} description={description}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.hrTime.field.cause')} required>
                        <Combobox
                            id="hr-month-cause"
                            hideSearch
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            options={causes}
                            selected={causes.find((option) => option.value === cause) ?? null}
                            setSelected={(option) => setCause((option?.value as ReopenCause | undefined) ?? null)}
                            caret
                        />
                    </FormField>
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="hr-month-reopen-submit">
                        {t('erp.hrTime.month.reopen')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
