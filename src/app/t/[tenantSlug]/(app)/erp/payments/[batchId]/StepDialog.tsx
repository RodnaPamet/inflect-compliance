'use client';

/**
 * The frame every step on a payment batch opens in (Inflect Business P21.4),
 * and the one way a step is sent. A refusal that means the screen is out of
 * date closes the dialog and reads the batch again; so does a step whose
 * answer never came, because a payment is never sent twice on a guess. Any
 * other refusal is shown in the server's words.
 */
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { PAYMENT_RELOAD_REASONS } from '@/lib/erp/payment-ui';
import { erpSend, type ErpSendResult } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';

export type StaleReason = 'changed' | 'lostAnswer';

export function useBatchStep(onStale: (why: StaleReason) => void) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** Send one step. `onRefused` may take a refusal this step words itself, or one it can send again. */
    async function send<T>(path: string, body: unknown, onDone: (answer: T) => void, onRefused?: (refusal: Extract<ErpSendResult<T>, { ok: false }>) => string | null) {
        setSaving(true);
        setError(null);
        const result = await erpSend<T>(apiUrl(path), body, t('erp.payments.step.failed'));
        setSaving(false);
        if (result.ok) {
            onDone(result.body);
            return;
        }
        const own = onRefused?.(result) ?? null;
        if (own !== null) setError(own);
        else if (result.status === 0) onStale('lostAnswer');
        else if (PAYMENT_RELOAD_REASONS.has(result.reason)) onStale('changed');
        else setError(result.message);
    }
    return { saving, error, setError, send };
}

export function StepDialog({
    title,
    description,
    confirm,
    confirmId,
    destructive = false,
    size,
    step,
    onConfirm,
    onClose,
    dismiss,
    children,
}: {
    title: string;
    description: string;
    confirm: string;
    confirmId: string;
    destructive?: boolean;
    size?: 'lg';
    step: { saving: boolean; error: string | null };
    onConfirm: () => void;
    onClose: () => void;
    dismiss?: string;
    children?: ReactNode;
}) {
    const t = useTranslations('modules');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !step.saving) onClose();
            }}
            title={title}
            description={description}
            size={size}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">{children}</div>
            </Modal.Body>
            {step.error && <DialogError id="erp-payment-step-error">{step.error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={step.saving}>
                        {dismiss ?? t('erp.payments.dismiss')}
                    </Button>
                    <Button variant={destructive ? 'destructive' : 'primary'} onClick={onConfirm} disabled={step.saving} loading={step.saving} id={confirmId}>
                        {confirm}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
