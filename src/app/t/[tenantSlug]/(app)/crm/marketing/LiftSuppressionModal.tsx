'use client';

/**
 * Lift a stop (Inflect Business P09.1b): a sales manager says why from the
 * closed list. The stop stays on record and the lift is a new fact; it is
 * refused when another stop or lift was recorded for the address meanwhile,
 * and the window then asks the person to read the list again.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { SUPPRESSION_LIFT_CODES, type SuppressionLiftCode, type SuppressionWire } from './marketing-ui';

export function LiftSuppressionModal({
    suppression,
    onClose,
    onLifted,
}: {
    suppression: SuppressionWire;
    onClose: () => void;
    onLifted: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState<SuppressionLiftCode>('ENTERED_IN_ERROR');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const options: ComboboxOption[] = useMemo(
        () => SUPPRESSION_LIFT_CODES.map((c) => ({ value: c, label: t(`crm.marketing.liftCode.${c}`) })),
        [t],
    );

    async function lift() {
        setError(null);
        setSaving(true);
        const result = await crmSend<SuppressionWire>(
            apiUrl(`/crm/marketing/suppressions/${suppression.id}/lift`),
            'POST',
            { code },
            t('crm.marketing.suppressions.liftForm.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_SUPPRESSION_LIFT_STALE' ? t('crm.marketing.suppressions.liftForm.stale') : result.message);
            return;
        }
        onLifted();
    }

    const title = t('crm.marketing.suppressions.liftForm.title');
    const description = t('crm.marketing.suppressions.liftForm.description', { address: suppression.addressHint });
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="sm"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.marketing.suppressions.liftForm.code')}>
                        <Combobox
                            hideSearch
                            matchTriggerWidth
                            options={options}
                            selected={options.find((o) => o.value === code) ?? null}
                            setSelected={(o) => {
                                if (o && (SUPPRESSION_LIFT_CODES as readonly string[]).includes(o.value)) setCode(o.value as SuppressionLiftCode);
                            }}
                            id="crm-marketing-suppression-lift-code"
                        />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-suppression-lift-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void lift()} disabled={saving} loading={saving} id="crm-marketing-suppression-lift-confirm">
                        {t('crm.marketing.suppressions.liftForm.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
