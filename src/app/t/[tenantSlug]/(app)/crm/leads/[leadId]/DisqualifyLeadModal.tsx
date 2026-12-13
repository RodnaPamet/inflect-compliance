'use client';

/**
 * Disqualify a lead, with the reason (Inflect Business P03.2b). The reason is
 * one of the server's codes, never free text, so the inbox can be read for
 * why leads were let go. The lead stays, closed, with its history.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { CRM_DISQUALIFY_REASON_VALUES, crmSend, type CrmDisqualifyReasonValue, type CrmLeadRow } from '../../_shared/crm-ui';
import { useCrmT } from '../../_shared/use-crm-ui';

export function DisqualifyLeadModal({
    lead,
    open,
    onClose,
    onDone,
}: {
    lead: CrmLeadRow;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [reason, setReason] = useState<CrmDisqualifyReasonValue | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const options: ComboboxOption[] = CRM_DISQUALIFY_REASON_VALUES.map((r) => ({
        value: r,
        label: t(`crm.leads.disqualifyReason.${r}`),
    }));

    async function disqualify() {
        if (!reason) {
            setError(t('crm.leads.disqualify.needReason'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(
            apiUrl(`/crm/leads/${lead.id}/disqualify`),
            'POST',
            { version: lead.version, reason },
            t('crm.leads.disqualify.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        setReason(null);
        onDone();
    }

    const title = t('crm.leads.disqualify.title');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={t('crm.leads.disqualify.description')}
        >
            <Modal.Header title={title} description={t('crm.leads.disqualify.description')} />
            <Modal.Body>
                <FormField label={t('crm.leads.disqualify.reasonLabel')}>
                    <Combobox
                        hideSearch
                        id="crm-disqualify-reason"
                        options={options}
                        selected={options.find((o) => o.value === reason) ?? null}
                        setSelected={(o) => setReason((o?.value as CrmDisqualifyReasonValue | undefined) ?? null)}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                        placeholder={t('crm.leads.disqualify.reasonPlaceholder')}
                    />
                </FormField>
                {error && (
                    <p className="mt-default text-sm text-content-error" role="alert">
                        {error}
                    </p>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="destructive" onClick={() => void disqualify()} disabled={saving} loading={saving} id="crm-disqualify-save">
                        {t('crm.leads.disqualify.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
