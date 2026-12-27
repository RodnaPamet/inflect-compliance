'use client';

/**
 * Decide a cash voucher somebody else prepared (Inflect Business P21).
 * Approving posts it to the books, and the server refuses when the box would
 * go below zero on any day: the dialog then says what the box holds and when.
 * A voucher that changed meanwhile is read again, never decided by itself.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ERP_CASH_VOUCHER_REJECT_CODES, type ErpCashVoucherRejectCode } from '@/lib/erp/cash';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { cashVoucherPath, type CashVoucherWire } from '@/lib/erp/cash-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';

export type CashVoucherStep = 'approve' | 'reject';
const RELOAD_REASONS: ReadonlySet<string> = new Set(['ERP_STALE_VERSION', 'ERP_CASH_VOUCHER_DECIDED']);

export function VoucherDecisionModal({
    step,
    voucher,
    onClose,
    onDone,
    onStale,
}: {
    step: CashVoucherStep;
    voucher: CashVoucherWire;
    onClose: () => void;
    onDone: (step: CashVoucherStep, voucher: CashVoucherWire) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState<ErpCashVoucherRejectCode | ''>('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const codes: ComboboxOption[] = ERP_CASH_VOUCHER_REJECT_CODES.map((c) => ({ value: c, label: t(`erp.cash.vouchers.rejectCode.${c}`) }));

    async function submit() {
        if (step === 'reject' && !code) {
            setError(t('erp.cash.vouchers.need.rejectCode'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ voucher: CashVoucherWire }>(
            apiUrl(`${cashVoucherPath(voucher.id)}/decide`),
            { expectedVersion: voucher.version, decision: step === 'approve' ? 'APPROVE' : 'REJECT', ...(step === 'reject' ? { rejectCode: code } : {}) },
            t('erp.cash.common.failed'),
        );
        setSaving(false);
        if (result.ok) onDone(step, result.body.voucher);
        else if (result.reason && RELOAD_REASONS.has(result.reason)) onStale();
        else if (result.reason === 'ERP_CASH_BOX_SHORT' && typeof result.details?.held === 'string' && typeof result.details.day === 'string') {
            setError(t('erp.cash.vouchers.boxShort', { amount: bankAmountText(result.details.held, voucher.currency, locale), day: formatDate(result.details.day) }));
        } else setError(result.message);
    }

    const title = t(`erp.cash.vouchers.step.${step}.title`);
    const description = t(`erp.cash.vouchers.step.${step}.desc`);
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
                <div className="space-y-default">
                    <p className="text-sm text-content-default">
                        {t(`erp.cash.vouchers.summary.${voucher.kind}`, { amount: bankAmountText(voucher.amount, voucher.currency, locale), box: voucher.cashBoxLabel, day: formatDate(voucher.day) })}
                    </p>
                    {step === 'reject' && (
                        <FormField label={t('erp.cash.vouchers.rejectReason')} required>
                            <Combobox
                                hideSearch
                                id="erp-cash-voucher-reject-code"
                                options={codes}
                                selected={codes.find((o) => o.value === code) ?? null}
                                setSelected={(o) => {
                                    setCode((o?.value ?? '') as ErpCashVoucherRejectCode | '');
                                    setError(null);
                                }}
                                placeholder={t('erp.cash.common.chooseReason')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-cash-voucher-decision-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.cash.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-cash-voucher-decision-confirm">
                        {t(`erp.cash.vouchers.step.${step}.confirm`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
