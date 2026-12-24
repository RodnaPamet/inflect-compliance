'use client';

/**
 * An act that takes a reason from a closed list (Inflect Business P25.3d1):
 * sending an order back, cancelling or closing it, dismissing a suggestion,
 * accepting or disputing a bill. The dialog names the version on screen; an
 * answer made on an older one is refused, the record is read again, and the
 * person decides again.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Picker, type PickerOption } from './Picker';
import { usePurchasingT } from './use-purchasing-ui';

export interface ReasonAct {
    /** Names the dialog's inputs, so a test and a label find them. */
    id: string;
    title: string;
    description: string;
    reasonLabel: string;
    options: readonly PickerOption[];
    confirmLabel: string;
    destructive: boolean;
    /** Relative to the tenant API. */
    path: string;
    body: (code: string) => unknown;
}

export function ReasonModal({
    act,
    open,
    onClose,
    onDone,
    onStale,
}: {
    act: ReasonAct;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setCode(null);
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        if (!code) {
            setError(t('common.needReason'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend(apiUrl(act.path), act.body(code), t('common.actFailed'));
        setSaving(false);
        if (result.ok) return onDone();
        setError(result.reason === 'ERP_STALE_VERSION' ? t('common.stale') : result.message);
        // Whatever moved it on, the record on screen is no longer the server's.
        if (result.status === 409) onStale();
    }

    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={act.title}
            description={act.description}
        >
            <Modal.Header title={act.title} description={act.description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={act.reasonLabel} required>
                        <Picker id={`${act.id}-reason`} options={act.options} value={code} onChange={setCode} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id={`${act.id}-error`}>
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('common.back')}
                    </Button>
                    <Button
                        variant={act.destructive ? 'destructive' : 'primary'}
                        onClick={() => void submit()}
                        disabled={saving}
                        loading={saving}
                        id={`${act.id}-submit`}
                    >
                        {act.confirmLabel}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
