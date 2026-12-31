'use client';

/**
 * One decision on a payee, an amount to pay or a payment limit (Inflect
 * Business P21). It names the version on screen. A record changed or decided
 * meanwhile is read again and the person acts again; any other refusal is
 * shown in the server's words.
 */
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { PAYMENT_MASTER_RELOAD_REASONS } from '@/lib/erp/payment-master-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';

export function StepModal<Answer>({
    id,
    title,
    description,
    path,
    version,
    body,
    fields = '',
    onClose,
    onDone,
    onStale,
    children,
}: {
    id: string;
    title: string;
    description: string;
    /** The route, relative to the tenant API. */
    path: string;
    version: number;
    /** What is sent beside the version, or the sentence that says what is missing. */
    body: () => Record<string, string> | string;
    /** What the fields hold now: an error goes away when it changes. */
    fields?: string;
    onClose: () => void;
    onDone: (answer: Answer) => void;
    onStale: () => void;
    children?: ReactNode;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [seen, setSeen] = useState(fields);
    if (seen !== fields) {
        setSeen(fields);
        setError(null);
    }

    async function submit() {
        const extra = body();
        if (typeof extra === 'string') {
            setError(extra);
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<Answer>(apiUrl(path), { expectedVersion: version, ...extra }, t('erp.paymentMaster.stepFailed'));
        setSaving(false);
        if (result.ok) onDone(result.body);
        else if (PAYMENT_MASTER_RELOAD_REASONS.has(result.reason)) onStale();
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
            {children && (
                <Modal.Body>
                    <div className="space-y-default">{children}</div>
                </Modal.Body>
            )}
            {error && <DialogError id={`${id}-error`}>{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.paymentMaster.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id={`${id}-confirm`}>
                        {title}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
