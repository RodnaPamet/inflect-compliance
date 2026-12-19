'use client';

/**
 * Rejecting a builder agent's version (Inflect Business P11.3c2b): the
 * reason is required, the author reads it on the version, and writes a new
 * version to change it. The server refuses the author and anybody who may
 * not decide; the sheet offers this only where it would not.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { sendBuilder, versionActionPath } from './agent-builder-ui';

export function RejectVersionModal({
    agentId,
    version,
    reasonMaxChars,
    onClose,
    onRejected,
}: {
    agentId: string;
    version: number;
    reasonMaxChars: number;
    onClose: () => void;
    onRejected: () => void;
}) {
    const t = useTranslations('agents');
    const tb = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const title = t('behaviour.reject.title', { version });
    const description = t('behaviour.reject.description');

    async function reject() {
        const trimmed = reason.trim();
        if (trimmed.length === 0) {
            setError(tb('agentBuilder.rejectReasonRequired'));
            return;
        }
        setBusy(true);
        setError(null);
        const result = await sendBuilder(
            apiUrl(versionActionPath(agentId, version, 'reject')),
            'POST',
            { reason: trimmed },
            tb('agentBuilder.actionFailed'),
        );
        setBusy(false);
        if (result.ok) onRejected();
        else setError(result.message);
    }

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !busy) onClose();
            }}
            title={title}
            description={description}
            size="md"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-default"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void reject();
                    }}
                >
                    <FormField label={t('behaviour.reject.reason')} description={t('behaviour.reject.reasonHint')} error={error ?? undefined} required>
                        <Textarea
                            id="agent-builder-reject-reason"
                            rows={4}
                            value={reason}
                            maxLength={reasonMaxChars}
                            disabled={busy}
                            onChange={(e) => setReason(e.target.value)}
                        />
                    </FormField>
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={busy}>
                        {tb('agentBuilder.cancel')}
                    </Button>
                    <Button variant="destructive" onClick={() => void reject()} disabled={busy} loading={busy} id="agent-builder-reject-confirm">
                        {t('behaviour.reject.confirm', { version })}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
