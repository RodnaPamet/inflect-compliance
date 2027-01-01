'use client';

/**
 * Add a tax or a salary to pay (Inflect Business P21): the payee, the amount,
 * the account it is owed on and the reference it comes from. It is entered
 * here by a person: a declaration that was accepted adds nothing by itself.
 * The same input sent again keeps its command id.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { isNapPaymentCode, NAP_PAYMENT_CODE_NAMES, NAP_PAYMENT_CODES } from '@/lib/erp/nap-payments';
import {
    accountTail,
    amountBody,
    commandFor,
    EMPTY_AMOUNT_FORM,
    liabilityAccounts,
    obligationKindOf,
    payeesForAmount,
    payeesPath,
    takesNapCode,
    type AmountForm,
    type LiabilityAccount,
    type ObligationWire,
    type PayeesPage,
    type SentCommand,
} from '@/lib/erp/payment-master-ui';
import { ERP_OBLIGATION_KINDS } from '@/lib/erp/payments';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';
import { useWholeList } from '../payees/use-whole-list';

interface Filing {
    id: string;
    service: string;
    periodLabel: string;
}

export function AddAmountModal({
    bookId,
    payroll,
    start = null,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    /** A salary is offered only to a reader who may see who is paid it. */
    payroll: boolean;
    /** The form as an approved return fills it in; null for an empty one. */
    start?: AmountForm | null;
    open: boolean;
    onClose: () => void;
    /** The amount was added: its id. */
    onDone: (amountId: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<AmountForm>(EMPTY_AMOUNT_FORM);
    const [sent, setSent] = useState<SentCommand | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setForm(start ?? EMPTY_AMOUNT_FORM);
            setSent(null);
            setError(null);
        }
    }

    const tax = form.obligationKind === 'TAX';
    const payees = useWholeList<PayeesPage['items'][number]>(open ? payeesPath(bookId) : null);
    const accounts = useTenantSWR<{ items: LiabilityAccount[] }>(open ? `/erp/books/${bookId}/accounts?kind=POSTING&controlKind=NONE` : null);
    const filings = useTenantSWR<{ items: Filing[] }>(open && tax ? `/erp/filings?bookId=${bookId}` : null);

    const kindOptions: ComboboxOption[] = ERP_OBLIGATION_KINDS.filter((k) => payroll || k !== 'PAYROLL').map((k) => ({ value: k, label: t(`erp.paymentMaster.amounts.kind.${k}`) }));
    const payeeOptions: ComboboxOption[] | undefined = useMemo(
        () => payees.items && payeesForAmount(payees.items, form.obligationKind).map((p) => ({ value: p.id, label: `${p.legalName} ${accountTail(p.ibanTail)}` })),
        [payees.items, form.obligationKind],
    );
    const currency = form.currency.trim().toUpperCase();
    const accountOptions: ComboboxOption[] | undefined = useMemo(
        () => accounts.data && liabilityAccounts(accounts.data.items, currency).map((a) => ({ value: a.id, label: `${a.code} ${a.label}` })),
        [accounts.data, currency],
    );
    const filingOptions: ComboboxOption[] = (filings.data?.items ?? []).map((f) => ({ value: f.id, label: `${t(`erp.paymentMaster.amounts.service.${f.service}`)} ${f.periodLabel}` }));
    const codeOptions: ComboboxOption[] = NAP_PAYMENT_CODES.map((c) => ({ value: c, label: `${c} ${NAP_PAYMENT_CODE_NAMES[c][locale === 'bg' ? 'bg' : 'en']}` }));
    const change = (patch: Partial<AmountForm>) => {
        setForm((f) => ({ ...f, ...patch }));
        setError(null);
    };

    async function submit() {
        const { missing, body } = amountBody(form);
        if (missing) {
            setError(t(`erp.paymentMaster.amounts.need.${missing}`));
            return;
        }
        const command = commandFor(sent, body, 'erp-amount');
        setSent(command);
        setSaving(true);
        setError(null);
        const result = await erpSend<{ obligation: ObligationWire }>(
            apiUrl(`/erp/books/${bookId}/payment-obligations`),
            { ...body, commandId: command.commandId },
            t('erp.paymentMaster.amounts.addFailed'),
        );
        setSaving(false);
        if (result.ok) onDone(result.body.obligation.id);
        else setError(result.message);
    }

    const title = t('erp.paymentMaster.amounts.addTitle');
    const description = t('erp.paymentMaster.amounts.addDesc');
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
                    <InlineNotice variant="info" id="erp-amount-add-filing-note">
                        {t('erp.paymentMaster.amounts.filingNever')}
                    </InlineNotice>
                    {start && (
                        <InlineNotice variant="info" id="erp-amount-add-from-return">
                            {t('erp.paymentMaster.amounts.prepare.check')}
                        </InlineNotice>
                    )}
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('erp.paymentMaster.amounts.kindLabel')} required>
                            <Combobox
                                hideSearch
                                id="erp-amount-kind"
                                options={kindOptions}
                                selected={kindOptions.find((o) => o.value === form.obligationKind) ?? null}
                                setSelected={(o) => change({ obligationKind: obligationKindOf(o?.value) ?? form.obligationKind, payeeId: '', filingId: '' })}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        <FormField label={t('erp.paymentMaster.amounts.label')} required>
                            <Input id="erp-amount-label" value={form.label} maxLength={140} onChange={(e) => change({ label: e.target.value })} />
                        </FormField>
                    </div>
                    <FormField
                        label={t('erp.paymentMaster.amounts.payee')}
                        description={t(payees.failed ? 'erp.paymentMaster.amounts.payeesFailed' : tax ? 'erp.paymentMaster.amounts.payeeDescTax' : 'erp.paymentMaster.amounts.payeeDescPayroll')}
                        required
                    >
                        <Combobox
                            id="erp-amount-payee-pick"
                            options={payeeOptions}
                            selected={payeeOptions?.find((o) => o.value === form.payeeId) ?? null}
                            setSelected={(o) => change({ payeeId: o?.value ?? '' })}
                            placeholder={t('erp.paymentMaster.amounts.payeePlaceholder')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <div className="grid grid-cols-1 gap-default md:grid-cols-4">
                        <FormField label={t('erp.paymentMaster.amounts.colAmount')} required>
                            <Input id="erp-amount-value" inputMode="decimal" value={form.amount} maxLength={24} onChange={(e) => change({ amount: e.target.value })} />
                        </FormField>
                        <FormField label={t('erp.paymentMaster.amounts.currency')} required>
                            <Input id="erp-amount-currency" value={form.currency} maxLength={3} onChange={(e) => change({ currency: e.target.value, ledgerAccountId: '' })} />
                        </FormField>
                        <FormField label={t('erp.paymentMaster.amounts.colDue')} className="md:col-span-2" required>
                            <DatePicker id="erp-amount-due" className="w-full" align="start" value={parseYMD(form.dueDay)} onChange={(next) => change({ dueDay: toYMD(next) ?? '' })} />
                        </FormField>
                    </div>
                    {takesNapCode(form) && (
                        <FormField label={t('erp.paymentMaster.amounts.nap.code')} description={t('erp.paymentMaster.amounts.nap.codeDesc')}>
                            <Combobox
                                hideSearch
                                id="erp-amount-nap-code"
                                options={codeOptions}
                                selected={codeOptions.find((o) => o.value === form.napPaymentCode) ?? null}
                                setSelected={(o) => change({ napPaymentCode: isNapPaymentCode(o?.value) ? o.value : '' })}
                                placeholder={t('erp.paymentMaster.amounts.nap.codePlaceholder')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <FormField
                        label={t('erp.paymentMaster.amounts.ledgerAccount')}
                        description={t(accounts.error ? 'erp.paymentMaster.amounts.accountsFailed' : 'erp.paymentMaster.amounts.ledgerAccountDesc')}
                        required
                    >
                        <Combobox
                            id="erp-amount-account"
                            options={accountOptions}
                            selected={accountOptions?.find((o) => o.value === form.ledgerAccountId) ?? null}
                            setSelected={(o) => change({ ledgerAccountId: o?.value ?? '' })}
                            placeholder={t('erp.paymentMaster.amounts.ledgerAccountPlaceholder')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('erp.paymentMaster.amounts.sourceKey')} description={t('erp.paymentMaster.amounts.sourceKeyDesc')} required>
                            <Input id="erp-amount-source" value={form.sourceKey} maxLength={80} onChange={(e) => change({ sourceKey: e.target.value })} />
                        </FormField>
                        <FormField label={t('erp.paymentMaster.amounts.sourceRevision')} description={t('erp.paymentMaster.amounts.sourceRevisionDesc')} required>
                            <Input id="erp-amount-revision" inputMode="numeric" value={form.sourceRevision} maxLength={6} onChange={(e) => change({ sourceRevision: e.target.value })} />
                        </FormField>
                    </div>
                    {tax && filingOptions.length > 0 && (
                        <FormField label={t('erp.paymentMaster.amounts.filing')} description={t('erp.paymentMaster.amounts.filingDesc')}>
                            <Combobox
                                id="erp-amount-filing"
                                options={filingOptions}
                                selected={filingOptions.find((o) => o.value === form.filingId) ?? null}
                                setSelected={(o) => change({ filingId: o?.value ?? '' })}
                                placeholder={t('erp.paymentMaster.amounts.filingPlaceholder')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-amount-add-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.paymentMaster.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-amount-save">
                        {title}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
