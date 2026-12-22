'use client';

/**
 * Post or discard a draft journal (Inflect Business P15.3b). The step names
 * the version on screen; a journal changed meanwhile is refused
 * (`ERP_STALE_VERSION`) and the page reads it again.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function JournalStepModal({
    step,
    journal,
    open,
    onClose,
    onDone,
    onStale,
}: {
    step: 'post' | 'discard';
    journal: { id: string; version: number };
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const key = step === 'post' ? 'postModal' : 'discardModal';

    async function submit() {
        setSaving(true);
        setError(null);
        const result = await erpSend(apiUrl(`/erp/journals/${journal.id}/${step}`), { expectedVersion: journal.version }, t(`erp.journal.${key}.failed`));
        setSaving(false);
        if (!result.ok) {
            if (result.reason === 'ERP_STALE_VERSION') {
                onStale();
                return;
            }
            setError(result.message);
            return;
        }
        onDone();
    }

    const title = t(`erp.journal.${key}.title`);
    const description = t(`erp.journal.${key}.description`);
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
                {error && (
                    <p className="text-sm text-content-error" role="alert" id="erp-journal-step-error">
                        {error}
                    </p>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.journal.cancel')}
                    </Button>
                    <Button
                        variant={step === 'discard' ? 'destructive' : 'primary'}
                        onClick={() => void submit()}
                        disabled={saving}
                        loading={saving}
                        id={`erp-journal-${step}-confirm`}
                    >
                        {t(`erp.journal.${key}.confirm`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
