'use client';

/**
 * Propose what a bank account may pay (Inflect Business P21): the most for
 * one payment, one batch and one day, the amount from which a second person
 * approves, and how long an approval lasts. Nothing changes until somebody
 * else puts it in force. The same input sent again keeps its command id.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { CashForecastHolding } from '@/lib/erp/cash-ui';
import { commandFor, EMPTY_LIMIT_FORM, limitBody, type LimitForm, type LimitWire, type SentCommand } from '@/lib/erp/payment-master-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';

export function ProposeLimitModal({
    bookId,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    open: boolean;
    onClose: () => void;
    /** The limit was proposed: its id. */
    onDone: (limitId: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<LimitForm>(EMPTY_LIMIT_FORM);
    const [sent, setSent] = useState<SentCommand | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setForm(EMPTY_LIMIT_FORM);
            setSent(null);
            setError(null);
        }
    }

    // The bank-accounts route needs bank access; the forecast names the accounts to a treasury reader.
    const cash = useTenantSWR<{ holdings: CashForecastHolding[] }>(open ? `/erp/books/${bookId}/cash-forecast?days=1` : null);
    const accounts: ComboboxOption[] | undefined = useMemo(
        () => cash.data?.holdings.filter((h) => h.kind === 'BANK_ACCOUNT' && h.open).map((h) => ({ value: h.id, label: `${h.label} ${h.currency}` })),
        [cash.data],
    );
    const change = (patch: Partial<LimitForm>) => {
        setForm((f) => ({ ...f, ...patch }));
        setError(null);
    };

    async function submit() {
        const { missing, body } = limitBody(form);
        if (missing) {
            setError(t(`erp.paymentMaster.limits.need.${missing}`));
            return;
        }
        const command = commandFor(sent, body, 'erp-limit');
        setSent(command);
        setSaving(true);
        setError(null);
        const result = await erpSend<{ limit: LimitWire }>(
            apiUrl(`/erp/books/${bookId}/payment-limits`),
            { ...body, commandId: command.commandId },
            t('erp.paymentMaster.limits.addFailed'),
        );
        setSaving(false);
        if (result.ok) onDone(result.body.limit.id);
        else setError(result.message);
    }

    const title = t('erp.paymentMaster.limits.addTitle');
    const description = t('erp.paymentMaster.limits.addDesc');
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
                    <FormField label={t('erp.paymentMaster.limits.colAccount')} description={cash.error ? t('erp.paymentMaster.limits.accountsFailed') : undefined} required>
                        <Combobox
                            id="erp-limit-account"
                            options={accounts}
                            selected={accounts?.find((o) => o.value === form.bankAccountId) ?? null}
                            setSelected={(o) => change({ bankAccountId: o?.value ?? '' })}
                            placeholder={t('erp.paymentMaster.limits.accountPlaceholder')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('erp.paymentMaster.limits.debtorBic')} description={t('erp.paymentMaster.limits.debtorBicDesc')} required>
                        <Input id="erp-limit-bic" value={form.debtorBic} maxLength={20} autoComplete="off" spellCheck={false} onChange={(e) => change({ debtorBic: e.target.value })} />
                    </FormField>
                    <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                        <FormField label={t('erp.paymentMaster.limits.colPayment')} required>
                            <Input id="erp-limit-payment" inputMode="decimal" value={form.instructionMax} maxLength={24} onChange={(e) => change({ instructionMax: e.target.value })} />
                        </FormField>
                        <FormField label={t('erp.paymentMaster.limits.batch')} required>
                            <Input id="erp-limit-batch" inputMode="decimal" value={form.batchMax} maxLength={24} onChange={(e) => change({ batchMax: e.target.value })} />
                        </FormField>
                        <FormField label={t('erp.paymentMaster.limits.colDay')} required>
                            <Input id="erp-limit-day" inputMode="decimal" value={form.dayMax} maxLength={24} onChange={(e) => change({ dayMax: e.target.value })} />
                        </FormField>
                    </div>
                    <FormField label={t('erp.paymentMaster.limits.colSecond')} description={t('erp.paymentMaster.limits.secondDesc')}>
                        <Input id="erp-limit-second" inputMode="decimal" value={form.secondApproverFrom} maxLength={24} onChange={(e) => change({ secondApproverFrom: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.paymentMaster.limits.approvalDays')} description={t('erp.paymentMaster.limits.approvalDaysDesc')} required>
                        <Input id="erp-limit-approval-days" inputMode="numeric" value={form.approvalDays} maxLength={2} onChange={(e) => change({ approvalDays: e.target.value })} />
                    </FormField>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-limit-add-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.paymentMaster.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-limit-save">
                        {title}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
