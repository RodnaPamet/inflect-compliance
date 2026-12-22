'use client';

/**
 * Draft the reversal of a posted journal (Inflect Business P15.3b): the same
 * lines with the sides swapped, on an entry date no earlier than the
 * original's. One command id per opening, so a retry replays the first
 * answer. A second person posts the reversal.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function ReverseJournalModal({
    journal,
    open,
    onClose,
    onDone,
}: {
    journal: { id: string; entryDate: string };
    open: boolean;
    onClose: () => void;
    onDone: (reversalId: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [entryDate, setEntryDate] = useState('');
    const [memo, setMemo] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newErpCommandId('erp-reversal'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setEntryDate('');
        setMemo('');
        setCommandId(newErpCommandId('erp-reversal'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        if (!entryDate) {
            setError(t('erp.journal.reverseModal.needDate'));
            return;
        }
        setSaving(true);
        setError(null);
        const body: { commandId: string; entryDate: string; memo?: string } = { commandId, entryDate };
        if (memo.trim()) body.memo = memo.trim();
        const result = await erpSend<{ id: string }>(apiUrl(`/erp/journals/${journal.id}/reversal`), body, t('erp.journal.reverseModal.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone(result.body.id);
    }

    const title = t('erp.journal.reverseModal.title');
    const description = t('erp.journal.reverseModal.description');
    const earliest = parseYMD(journal.entryDate);
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.journal.reverseModal.entryDate')} required>
                        <DatePicker
                            id="erp-journal-reverse-date"
                            className="w-full"
                            align="start"
                            value={parseYMD(entryDate)}
                            onChange={(next) => setEntryDate(toYMD(next) ?? '')}
                            disabledDays={earliest ? { before: earliest } : undefined}
                        />
                    </FormField>
                    <FormField label={t('erp.journal.reverseModal.memo')}>
                        <Textarea id="erp-journal-reverse-memo" value={memo} onChange={(e) => setMemo(e.target.value)} rows={2} maxLength={1000} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-journal-reverse-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.journal.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-journal-reverse-confirm">
                        {t('erp.journal.reverseModal.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
