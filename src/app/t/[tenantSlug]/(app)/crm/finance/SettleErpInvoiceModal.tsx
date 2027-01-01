'use client';

/**
 * Settle an invoice ERP issued for an entry that could not take it: until then
 * nothing else can issue one for the entry. The choices are the server's
 * (`options`, by `erpNoticeOptions`): ERP's invoice is the entry's own, the
 * invoice the entry already has stays, or another invoice is safe, which needs
 * finance's written reason. An ERP invoice that is voided in ERP settles itself,
 * and the dialog says so. It names the version on screen and one command id per
 * opening, so sending again after a lost answer repeats the same command.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import type { CrmErpNoticeSettleCode } from '@/lib/crm/invoice-erp-notice';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import { erpSettleBody, REFERENCE_NOTE_MAX, type ErpInvoiceWire, type IntentWire } from './finance-ui';

const COMMAND_PREFIX = 'crm-invoice-erp';

export function SettleErpInvoiceModal({
    intent,
    invoice,
    open,
    onClose,
    onDone,
    onStale,
}: {
    intent: Pick<IntentWire, 'id' | 'version'>;
    invoice: Pick<ErpInvoiceWire, 'id' | 'documentNumber' | 'options'>;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    /** The entry or the invoice changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [settleCode, setSettleCode] = useState<CrmErpNoticeSettleCode | null>(null);
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId(COMMAND_PREFIX));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setSettleCode(null);
        setNote('');
        setCommandId(newQuoteCommandId(COMMAND_PREFIX));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        const built = erpSettleBody({ settleCode, note }, invoice, intent.version, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.erpInvoice.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(`/crm/finance/intents/${intent.id}/also-issued`), 'POST', built.body, t('crm.finance.erpInvoice.failed'));
        setSaving(false);
        if (!result.ok) {
            const stale = result.reason === 'CRM_STALE_VERSION';
            setError(stale ? t('crm.finance.stale') : result.message);
            if (stale || result.reason === 'CRM_INVOICE_ERP_SETTLE_REFUSED' || result.reason === 'CRM_INVOICE_ERP_NOTICE_SETTLED') onStale();
            return;
        }
        onDone();
    }

    const title = t('crm.finance.erpInvoice.title');
    const description = t('crm.finance.erpInvoice.description', { number: invoice.documentNumber });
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
                    <p className="text-sm text-content-muted" id="crm-finance-erp-void-hint">
                        {t('crm.finance.erpInvoice.voidHint')}
                    </p>
                    <FormField label={t('crm.finance.field.decision')} required>
                        <RadioGroup
                            id="crm-finance-erp-decision"
                            aria-label={t('crm.finance.field.decision')}
                            className="space-y-1.5"
                            value={settleCode ?? ''}
                            onValueChange={(v) => setSettleCode(invoice.options.find((o) => o === v) ?? null)}
                        >
                            {invoice.options.map((o) => (
                                <label key={o} className="flex items-start gap-compact text-sm">
                                    <RadioGroupItem value={o} id={`crm-finance-erp-decision-${o.toLowerCase()}`} size="sm" className="mt-0.5" />
                                    <span>
                                        <span className="block font-medium text-content-default">{t(`crm.finance.erpInvoice.option.${o}`)}</span>
                                        <span className="block text-content-muted">{t(`crm.finance.erpInvoice.optionHint.${o}`)}</span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={t('crm.finance.field.note')} required={settleCode === 'OTHER'}>
                        <Textarea id="crm-finance-erp-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={REFERENCE_NOTE_MAX} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-erp-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-erp-confirm">
                        {t('crm.finance.review.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
