'use client';

/**
 * Prepare a cash voucher (Inflect Business P21): money in or out of one box,
 * the day, the account on the other side and the reason. It changes nothing
 * in the box until somebody else approves it. The same input sent again keeps
 * its command, so an answer lost on the way never writes a second voucher.
 */
import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { ERP_CASH_VOUCHER_KINDS, type ErpCashVoucherKind } from '@/lib/erp/cash';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { cashCommandId, cashVoucherBody, fitsCounterSide, type CashBoxWire, type CashLedgerAccount, type CashVoucherForm, type CashVoucherWire } from '@/lib/erp/cash-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';
import { useCashAccounts } from '../cash-parts';

export function VoucherModal({
    bookId,
    today,
    boxes,
    preferredBoxId,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    /** The latest day the server takes. */
    today: string;
    /** The boxes the server takes a voucher for. */
    boxes: CashBoxWire[];
    preferredBoxId: string | null;
    open: boolean;
    onClose: () => void;
    onDone: (voucherId: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const blank = (): CashVoucherForm => ({
        cashBoxId: boxes.find((b) => b.id === preferredBoxId)?.id ?? (boxes.length === 1 ? boxes[0].id : ''),
        kind: 'PAYMENT',
        amount: '',
        day: today,
        counterAccountId: '',
        memo: '',
        documentRef: '',
        fiscalReceiptRef: '',
    });
    const [form, setForm] = useState(blank);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);
    const commands = useRef(new Map<string, string>());
    if (open && !wasOpen) {
        setWasOpen(true);
        setForm(blank());
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const box = boxes.find((b) => b.id === form.cashBoxId) ?? null;
    const currency = box?.currency ?? null;
    // Money between two drawers goes through a transit account, so no drawer's own account is offered.
    const drawerAccountIds = boxes.map((b) => b.ledgerAccountId);
    const fits = (a: CashLedgerAccount) => currency !== null && fitsCounterSide(a, { currency, day: form.day, drawerAccountIds });
    const accounts = useCashAccounts(open && box ? bookId : null, fits);
    const boxOptions: ComboboxOption[] = boxes.map((b) => ({ value: b.id, label: `${b.label} · ${b.currency}` }));
    const change = (patch: Partial<CashVoucherForm>) => {
        setForm((f) => ({ ...f, ...patch }));
        setError(null);
    };

    async function submit() {
        const counter = accounts.options?.some((o) => o.value === form.counterAccountId) ? form.counterAccountId : '';
        const request = cashVoucherBody({ ...form, cashBoxId: box?.id ?? '', counterAccountId: counter });
        if (!request.ok) {
            setError(t(`erp.cash.vouchers.need.${request.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ voucher: CashVoucherWire }>(
            apiUrl(`/erp/books/${bookId}/cash-vouchers`),
            { commandId: cashCommandId(commands.current, 'cash-voucher', request.body), ...request.body },
            t('erp.cash.common.lostAnswer'),
        );
        setSaving(false);
        if (result.ok) onDone(result.body.voucher.id);
        else setError(result.message);
    }

    const title = t('erp.cash.vouchers.addTitle');
    const description = t('erp.cash.vouchers.addDesc');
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
                    <FormField
                        label={t('erp.cash.common.box')}
                        description={box ? t('erp.cash.vouchers.boxHolds', { amount: bankAmountText(box.balance, box.currency, locale) }) : undefined}
                        required
                    >
                        <Combobox
                            hideSearch
                            id="erp-cash-voucher-box"
                            options={boxOptions}
                            selected={boxOptions.find((o) => o.value === form.cashBoxId) ?? null}
                            setSelected={(o) => change({ cashBoxId: o?.value ?? '' })}
                            placeholder={t('erp.cash.common.chooseBox')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <div className="space-y-tight">
                        <p className="text-sm font-medium text-content-default" id="erp-cash-voucher-kind-label">
                            {t('erp.cash.vouchers.kind')}
                        </p>
                        <RadioGroup
                            className="flex flex-wrap gap-x-default gap-y-tight"
                            aria-labelledby="erp-cash-voucher-kind-label"
                            value={form.kind}
                            onValueChange={(v) => change({ kind: v as ErpCashVoucherKind })}
                        >
                            {ERP_CASH_VOUCHER_KINDS.map((kind) => (
                                <label key={kind} className="flex cursor-pointer items-center gap-tight text-sm text-content-default">
                                    <RadioGroupItem value={kind} size="sm" id={`erp-cash-voucher-kind-${kind}`} />
                                    {t(`erp.cash.vouchers.kindOf.${kind}`)}
                                </label>
                            ))}
                        </RadioGroup>
                    </div>
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={currency ? t('erp.cash.vouchers.amountIn', { currency }) : t('erp.cash.vouchers.amount')} required>
                            <Input id="erp-cash-voucher-amount" value={form.amount} inputMode="decimal" autoComplete="off" maxLength={20} onChange={(e) => change({ amount: e.target.value })} />
                        </FormField>
                        <FormField label={t('erp.cash.common.day')} required>
                            <DatePicker
                                id="erp-cash-voucher-day"
                                className="w-full"
                                align="start"
                                value={parseYMD(form.day)}
                                onChange={(next) => change({ day: toYMD(next) ?? '' })}
                                disabledDays={parseYMD(today) ? { after: parseYMD(today) as Date } : undefined}
                            />
                        </FormField>
                    </div>
                    <FormField
                        label={t(`erp.cash.vouchers.counterAccount.${form.kind}`)}
                        description={t(box ? `erp.cash.vouchers.counterAccountDesc.${accounts.state}` : 'erp.cash.vouchers.counterAccountDesc.box')}
                        required
                    >
                        <Combobox
                            id="erp-cash-voucher-account"
                            options={box ? accounts.options : []}
                            selected={accounts.options?.find((o) => o.value === form.counterAccountId) ?? null}
                            setSelected={(o) => change({ counterAccountId: o?.value ?? '' })}
                            placeholder={t('erp.cash.common.chooseAccount')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('erp.cash.vouchers.memo')} description={t('erp.cash.vouchers.memoDesc')} required>
                        <Textarea id="erp-cash-voucher-memo" value={form.memo} rows={2} maxLength={500} onChange={(e) => change({ memo: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.cash.vouchers.documentRef')} description={t('erp.cash.vouchers.documentRefDesc')}>
                        <Input id="erp-cash-voucher-document" value={form.documentRef} maxLength={60} autoComplete="off" onChange={(e) => change({ documentRef: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.cash.vouchers.fiscalReceipt')} description={t('erp.cash.vouchers.fiscalReceiptDesc')}>
                        <Input id="erp-cash-voucher-fiscal" value={form.fiscalReceiptRef} maxLength={60} autoComplete="off" onChange={(e) => change({ fiscalReceiptRef: e.target.value })} />
                    </FormField>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-cash-voucher-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.cash.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-cash-voucher-save">
                        {t('erp.cash.vouchers.addConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
