'use client';

/** Saying that a paper does not apply, with why and when to ask again, or that it does after all, with its day. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import type { CompanyPaperView } from '@/app-layer/usecases/company-papers';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { monthsAfter, type PaperStanding } from '@/lib/company-papers/standing';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { sendPapers } from './company-papers-ui';

export function StandingModal({
    paper,
    taskId,
    to,
    today,
    onClose,
    onSaved,
}: {
    paper: CompanyPaperView['paper'];
    taskId: string;
    to: PaperStanding;
    today: string;
    onClose: () => void;
    onSaved: () => void | Promise<void>;
}) {
    const t = useTranslations('companyPapers');
    const apiUrl = useTenantApiUrl();
    const not = to === 'NOT_APPLICABLE';
    const [reason, setReason] = useState('');
    const [dueOn, setDueOn] = useState(monthsAfter(today, not ? 12 : 1));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const title = t(not ? 'standing.notTitle' : 'standing.appliesTitle');
    const description = t(not ? 'standing.notDescription' : 'standing.appliesDescription');
    const complete = dueOn !== '' && (!not || reason.trim().length >= 3);

    async function save() {
        setSaving(true);
        setError(null);
        const body = { standing: to, taskId, dueOn, ...(not ? { reason: reason.trim() } : {}) };
        const result = await sendPapers(apiUrl(`/company-papers/${paper}/standing`), 'PUT', body, t('saveFailed'));
        setSaving(false);
        if (result.ok) await onSaved();
        else setError(result.message);
    }

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    {not && (
                        <FormField label={t('standing.reason')} required>
                            <Textarea
                                id="company-paper-reason"
                                value={reason}
                                maxLength={300}
                                rows={3}
                                placeholder={t('standing.reasonPlaceholder')}
                                onChange={(e) => setReason(e.target.value)}
                            />
                        </FormField>
                    )}
                    <FormField label={t(not ? 'standing.checkOn' : 'standing.dueOn')} required>
                        <DatePicker
                            id="company-paper-day"
                            className="w-full"
                            align="start"
                            value={parseYMD(dueOn)}
                            onChange={(next) => setDueOn(toYMD(next) ?? '')}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="company-paper-standing-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('standing.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving || !complete} loading={saving} id="company-paper-standing-save">
                        {t('standing.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
