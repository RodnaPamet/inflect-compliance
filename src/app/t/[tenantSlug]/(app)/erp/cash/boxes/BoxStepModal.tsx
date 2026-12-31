'use client';

/**
 * Change who keeps a cash box, or close an empty one (Inflect Business P21).
 * Both name the version on screen. A box somebody changed meanwhile is read
 * again and nothing is sent by itself.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { UserCombobox } from '@/components/ui/user-combobox';
import { cashBoxPath, type CashBoxWire } from '@/lib/erp/cash-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useCurrentUserId, useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';

export type CashBoxStep = 'custodian' | 'close';
/** Refusals that say the box on screen is not the box as it is now. */
const RELOAD_REASONS: ReadonlySet<string> = new Set(['ERP_STALE_VERSION', 'ERP_CASH_BOX_BUSY', 'ERP_CASH_BOX_NOT_EMPTY', 'ERP_CASH_BOX_CLOSED']);

export function BoxStepModal({
    step,
    box,
    onClose,
    onDone,
    onStale,
}: {
    step: CashBoxStep;
    box: CashBoxWire;
    onClose: () => void;
    onDone: (step: CashBoxStep, box: CashBoxWire) => void;
    /** The box moved: the server's sentence, to show beside it as it is now. */
    onStale: (message: string | null) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const viewerId = useCurrentUserId();
    const [custodianUserId, setCustodianUserId] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit() {
        if (step === 'custodian' && (!custodianUserId || custodianUserId === box.custodianUserId)) {
            setError(t('erp.cash.boxes.need.otherCustodian'));
            return;
        }
        if (step === 'custodian' && custodianUserId === viewerId) {
            setError(t('erp.cash.boxes.need.notYourself'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ cashBox: CashBoxWire }>(
            apiUrl(`${cashBoxPath(box.id)}/${step}`),
            { expectedVersion: box.version, ...(step === 'custodian' ? { custodianUserId } : {}) },
            t('erp.cash.common.failed'),
        );
        setSaving(false);
        if (result.ok) onDone(step, result.body.cashBox);
        else if (result.reason && RELOAD_REASONS.has(result.reason)) onStale(result.reason === 'ERP_STALE_VERSION' ? null : result.message);
        else setError(result.message);
    }

    const title = t(`erp.cash.boxes.step.${step}.title`);
    const description = t(`erp.cash.boxes.step.${step}.desc`, { name: box.label });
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
                {step === 'custodian' ? (
                    <FormField label={t('erp.cash.boxes.newCustodian')} required>
                        <UserCombobox
                            tenantSlug={tenantSlug}
                            id="erp-cash-box-new-custodian"
                            selectedId={custodianUserId}
                            onChange={(userId) => {
                                setCustodianUserId(userId);
                                setError(null);
                            }}
                            placeholder={t('erp.cash.common.choosePerson')}
                            matchTriggerWidth
                            forceDropdown
                        />
                    </FormField>
                ) : (
                    <p className="text-sm text-content-default">{t('erp.cash.boxes.closeFinal')}</p>
                )}
            </Modal.Body>
            {error && <DialogError id="erp-cash-box-step-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.cash.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-cash-box-step-confirm">
                        {t(`erp.cash.boxes.step.${step}.confirm`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
