'use client';

/** Records whom annex 13 names. Nothing opens to that person until somebody else puts it in force. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { UserCombobox } from '@/components/ui/user-combobox';
import { benefitPath, isSha256 } from '@/lib/erp/benefits/benefits-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { DayField } from '../../DayField';
import { HrDialog } from '../../HrDialog';
import { useCommandId, useHrSend, useHrT } from '../../use-hr-ui';
import { EvidenceField } from '../_filing/EvidenceField';
import { TextField } from '../fields';

export function MandateModal({ bookId, today, onClose, onReread, onDone }: { bookId: string; today: string; onClose: () => void; onReread: () => void; onDone: () => void }) {
    const t = useHrT();
    const send = useHrSend();
    const commandFor = useCommandId();
    const { tenantSlug } = useTenantContext();
    const [signer, setSigner] = useState<string | null>(null);
    const [reference, setReference] = useState('');
    const [sha256, setSha256] = useState('');
    const [validFrom, setValidFrom] = useState(today);
    const [validTo, setValidTo] = useState('');
    return (
        <HrDialog
            id="noi-mandate"
            title={t('erp.benefits.mandates.ask.title')}
            description={t('erp.benefits.mandates.ask.description')}
            submitLabel={t('erp.benefits.mandates.ask.submit')}
            version={null}
            send={() => {
                if (!signer) return t('erp.benefits.need.signer');
                if (reference.trim().length < 3) return t('erp.benefits.need.reference');
                if (sha256.trim() === '') return t('erp.benefits.need.evidence');
                if (!isSha256(sha256)) return t('erp.benefits.need.checksum');
                if (validFrom === '') return t('erp.benefits.need.validFrom');
                if (validTo !== '' && validTo < validFrom) return t('erp.benefits.need.validTo');
                const body = { bookId, signerUserId: signer, evidenceReference: reference.trim(), evidenceSha256: sha256.trim().toLowerCase(), validFrom, ...(validTo ? { validTo } : {}) };
                return send(benefitPath.mandates(), { ...body, commandId: commandFor(body) });
            }}
            onClose={onClose}
            onReread={onReread}
            onDone={onDone}
        >
            <FormField label={t('erp.benefits.mandates.col.signer')} description={t('erp.benefits.mandates.ask.signerHint')} required>
                <UserCombobox id="noi-mandate-signer" tenantSlug={tenantSlug} seatsOf="ERP" selectedId={signer} onChange={(userId) => setSigner(userId)} placeholder={t('erp.benefits.choose')} required forceDropdown matchTriggerWidth />
            </FormField>
            <TextField id="noi-mandate-reference" label={t('erp.benefits.mandates.col.evidence')} required value={reference} onChange={setReference} description={t('erp.benefits.mandates.ask.referenceHint')} maxLength={200} />
            <EvidenceField id="noi-mandate-sha256" label={t('erp.benefits.mandates.ask.scan')} hint={t('erp.benefits.mandates.ask.scanHint')} required value={sha256} onChange={setSha256} />
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <DayField id="noi-mandate-from" label={t('erp.benefits.mandates.ask.validFrom')} required value={validFrom} onChange={setValidFrom} />
                <DayField id="noi-mandate-to" label={t('erp.benefits.mandates.ask.validTo')} value={validTo} onChange={setValidTo} description={t('erp.benefits.mandates.ask.validToHint')} />
            </div>
        </HrDialog>
    );
}
