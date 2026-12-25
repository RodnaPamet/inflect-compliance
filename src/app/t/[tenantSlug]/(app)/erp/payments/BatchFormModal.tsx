'use client';

/**
 * A payment batch as somebody prepares it (Inflect Business P21.4): what it
 * pays, from which account, on which day, and each item with its amount, its
 * verified payee and the text the payee's bank shows. The same form edits a
 * batch that has not left and makes a failed payment again in a new batch;
 * either way it needs approval again. An item that cannot be paid stays on
 * the list and says why.
 *
 * No total is added up here: the batch shows the server's. A new batch goes
 * out under one command id kept while the same thing is sent again, so a lost
 * answer sent again finds the batch rather than preparing a second one.
 */
import { useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { addUtcDays, parseYMD, startOfUtcDay, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAccountName, bankAmountText } from '@/lib/erp/bank-match-ui';
import {
    accountTailText,
    formLineOfSeed,
    PAYMENT_RELOAD_REASONS,
    payableItemsPath,
    paymentBatchPath,
    paymentChoices,
    paymentCommandFor,
    paymentFormBody,
    seedOfFailedLine,
    seedsOfBatch,
    startingPaymentLine,
    type PayableItemWire,
    type PaymentBatchAnswer,
    type PaymentBatchLineWire,
    type PaymentBatchWire,
    type PaymentChoice,
    type PaymentForm,
    type PaymentFormLine,
    type SentCommand,
} from '@/lib/erp/payment-ui';
import { paymentAccountsPath, type PaymentAccountsAnswer } from '@/lib/erp/payment-master-ui';
import { ERP_BATCH_KINDS, type ErpBatchKind } from '@/lib/erp/payments';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../bank/DialogError';
import { useBankList } from '../bank/use-bank-work';

export type BatchFormStart = { mode: 'create' } | { mode: 'edit'; batch: PaymentBatchWire } | { mode: 'again'; batch: PaymentBatchWire; line: PaymentBatchLineWire };

/** The bank's file carries this much of the text beside a payment. */
const REMITTANCE_MAX = 140;
const EXECUTION_DAYS_AHEAD = 366;

function startingForm(start: BatchFormStart): PaymentForm {
    const today = toYMD(new Date()) ?? '';
    if (start.mode === 'create') return { kind: 'SUPPLIER', bankAccountId: '', executionDay: today, lines: [] };
    const { batch } = start;
    const seeds = start.mode === 'edit' ? seedsOfBatch(batch.lines ?? []) : [seedOfFailedLine(start.line)];
    return {
        kind: batch.kind,
        bankAccountId: batch.bankAccount.id,
        executionDay: start.mode === 'edit' && batch.executionDay >= today ? batch.executionDay : today,
        lines: seeds.map(formLineOfSeed),
    };
}

export function BatchFormModal({
    bookId,
    payroll,
    start,
    onClose,
    onSaved,
    onStale,
}: {
    bookId: string;
    /** Whether this person may prepare salaries. */
    payroll: boolean;
    start: BatchFormStart;
    onClose: () => void;
    onSaved: (batch: PaymentBatchWire) => void;
    /** The batch being changed moved on, or no answer came: it is read again. */
    onStale?: (why: 'changed' | 'lostAnswer') => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<PaymentForm>(() => startingForm(start));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sent = useRef<SentCommand | null>(null);

    const creating = start.mode === 'create';
    const editing = start.mode === 'edit' ? start.batch : null;
    const accountsRead = useTenantSWR<PaymentAccountsAnswer>(creating ? paymentAccountsPath(bookId) : null);
    const accounts = accountsRead.data?.items;
    const account = accounts?.find((a) => a.id === form.bankAccountId) ?? null;
    const currency = creating ? (account?.currency ?? null) : start.batch.currency;

    const itemsPath = (cursor?: string) => payableItemsPath(bookId, currency as string, form.kind, cursor);
    const items = useBankList<PayableItemWire>(currency ? itemsPath() : null, itemsPath, { path: null, page: null });
    const [seeds] = useState(() => (start.mode === 'edit' ? seedsOfBatch(start.batch.lines ?? []) : start.mode === 'again' ? [seedOfFailedLine(start.line)] : []));
    const choices = useMemo(() => paymentChoices(seeds, items.items), [seeds, items.items]);
    const needsSuppliers = form.kind === 'SUPPLIER' && choices.some((c) => c.payees.length === 0 && c.supplierId);
    const suppliers = useTenantSWR<{ items: Array<{ id: string; legalName: string }> }>(needsSuppliers ? '/erp/suppliers?limit=100' : null);

    const money = (text: string) => (currency ? bankAmountText(text, currency, locale) : text);
    const itemName = (c: PaymentChoice) => c.label ?? t('erp.payments.noDocument');
    const partyName = (c: PaymentChoice) => c.payees[0]?.name || suppliers.data?.items.find((s) => s.id === c.supplierId)?.legalName || null;

    // A correction takes the refusal back: it was about the form as it stood.
    const change = (patch: Partial<PaymentForm>) => {
        setForm((current) => ({ ...current, ...patch }));
        setError(null);
    };
    const changeLine = (key: string, patch: Partial<PaymentFormLine>) => {
        setForm((current) => ({ ...current, lines: current.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
        setError(null);
    };
    const toggle = (choice: PaymentChoice, on: boolean) => {
        setForm((current) => ({
            ...current,
            lines: on ? [...current.lines.filter((l) => l.key !== choice.key), startingPaymentLine(choice)] : current.lines.filter((l) => l.key !== choice.key),
        }));
        setError(null);
    };

    async function submit() {
        const built = paymentFormBody(form, choices);
        if (!built.ok) {
            const about = built.key === null ? null : choices.find((c) => c.key === built.key);
            const need = t(`erp.payments.form.need.${built.missing}`);
            setError(about ? t('erp.payments.form.needFor', { item: itemName(about), need }) : need);
            return;
        }
        setSaving(true);
        setError(null);
        let result;
        if (editing) {
            result = await erpSend<PaymentBatchAnswer>(apiUrl(`${paymentBatchPath(editing.id)}/edit`), { expectedVersion: editing.version, ...built.body }, t('erp.payments.form.failed'));
        } else {
            const body = { batchKind: form.kind, bankAccountId: form.bankAccountId, ...built.body };
            sent.current = paymentCommandFor(sent.current, 'erp-payment-batch', body);
            result = await erpSend<PaymentBatchAnswer>(apiUrl(`/erp/books/${bookId}/payment-batches`), { ...body, commandId: sent.current.id }, t('erp.payments.form.failed'));
        }
        setSaving(false);
        if (result.ok) {
            onSaved(result.body.batch);
            return;
        }
        if (editing && onStale && (result.status === 0 || PAYMENT_RELOAD_REASONS.has(result.reason))) {
            onStale(result.status === 0 ? 'lostAnswer' : 'changed');
            return;
        }
        setError(result.status === 0 ? t('erp.payments.form.lostAnswer') : result.message);
    }

    const title = t(`erp.payments.form.title_${start.mode}`);
    const description = t(`erp.payments.form.desc_${start.mode}`);
    const kindOptions = ERP_BATCH_KINDS.filter((k) => k !== 'PAYROLL' || payroll).map((k) => ({ value: k as string, label: t(`erp.payments.kind.${k}`) }));
    const accountOptions = accounts?.map((a) => ({ value: a.id, label: `${bankAccountName(a)} · ${a.currency}` }));
    const today = startOfUtcDay(new Date());

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-section">
                    {editing && editing.status !== 'PREPARED' && (
                        <InlineNotice variant="warning" id="erp-payment-form-reapprove">
                            {t('erp.payments.form.reapprove')}
                        </InlineNotice>
                    )}
                    {accountsRead.error && (
                        <InlineNotice variant="error" id="erp-payment-form-accounts-failed">
                            {t('erp.payments.form.accountsFailed')}
                        </InlineNotice>
                    )}
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        {creating && (
                            <>
                                <FormField label={t('erp.payments.form.kind')} required>
                                    <Combobox
                                        hideSearch
                                        id="erp-payment-form-kind"
                                        options={kindOptions}
                                        selected={kindOptions.find((o) => o.value === form.kind) ?? null}
                                        setSelected={(o) => o && o.value !== form.kind && change({ kind: o.value as ErpBatchKind, lines: [] })}
                                        matchTriggerWidth
                                        buttonProps={{ className: 'w-full' }}
                                        caret
                                    />
                                </FormField>
                                <FormField label={t('erp.payments.form.account')} description={accounts?.length === 0 ? t('erp.payments.form.accountsMissing') : undefined} required>
                                    <Combobox
                                        hideSearch
                                        id="erp-payment-form-account"
                                        options={accountOptions}
                                        selected={accountOptions?.find((o) => o.value === form.bankAccountId) ?? null}
                                        setSelected={(o) => o && o.value !== form.bankAccountId && change({ bankAccountId: o.value, lines: [] })}
                                        placeholder={t('erp.payments.form.accountPlaceholder')}
                                        matchTriggerWidth
                                        buttonProps={{ className: 'w-full' }}
                                        caret
                                    />
                                </FormField>
                            </>
                        )}
                        <FormField label={t('erp.payments.form.day')} description={t('erp.payments.form.dayDesc')} required>
                            <DatePicker
                                id="erp-payment-form-day"
                                className="w-full"
                                align="start"
                                value={parseYMD(form.executionDay)}
                                onChange={(next) => change({ executionDay: toYMD(next) ?? '' })}
                                disabledDays={[{ before: today }, { after: addUtcDays(today, EXECUTION_DAYS_AHEAD) }]}
                            />
                        </FormField>
                    </div>

                    <section className="space-y-default">
                        <Heading level={2}>{t('erp.payments.form.items')}</Heading>
                        {!currency && <p className="text-sm text-content-muted">{t('erp.payments.form.chooseAccountFirst')}</p>}
                        {currency && items.failed && (
                            <InlineNotice variant="error" id="erp-payment-form-items-failed">
                                {t('erp.payments.form.itemsFailed')}
                            </InlineNotice>
                        )}
                        {currency && items.loading && <p className="text-sm text-content-muted">{t('erp.payments.reading')}</p>}
                        {currency && !items.loading && !items.failed && choices.length === 0 && (
                            <p className="text-sm text-content-muted" id="erp-payment-form-nothing">
                                {t('erp.payments.form.nothing', { currency })}
                            </p>
                        )}
                        <ul className="space-y-compact">
                            {choices.map((choice) => {
                                const line = form.lines.find((l) => l.key === choice.key) ?? null;
                                const outside = items.items.find((i) => i.itemId === choice.itemId)?.paidOutside ?? null;
                                const facts = [
                                    partyName(choice),
                                    choice.dueDay && t('erp.payments.form.due', { day: formatDate(choice.dueDay) }),
                                    choice.remaining !== null && choice.blocked !== 'IN_PAYMENTS' && t('erp.payments.form.remaining', { amount: money(choice.remaining) }),
                                ].filter(Boolean);
                                return (
                                    <ShadedRow as="li" key={choice.key} padding="none" selected={line !== null} className="space-y-default p-default" data-testid="erp-payment-form-item">
                                        <label className="flex items-start gap-compact text-sm">
                                            <Checkbox
                                                id={`erp-payment-item-${choice.key}`}
                                                className="mt-0.5"
                                                checked={line !== null}
                                                // What was chosen may always be taken out again.
                                                disabled={choice.blocked !== null && line === null}
                                                onCheckedChange={(on) => toggle(choice, on === true)}
                                            />
                                            <span className="min-w-0 space-y-tight">
                                                <span className="block break-words text-content-emphasis">{itemName(choice)}</span>
                                                <span className="block break-words tabular-nums text-content-muted">{facts.join(' · ')}</span>
                                                {choice.blocked && <span className="block text-content-warning">{t(`erp.payments.form.blocked.${choice.blocked}`)}</span>}
                                            </span>
                                        </label>
                                        {line && outside && (
                                            <InlineNotice variant="warning" id={`erp-payment-outside-${choice.key}`}>
                                                {t(`erp.payments.form.paidOutside.${outside.code}`, { number: outside.voucherNumber ?? 0 })}
                                            </InlineNotice>
                                        )}
                                        {line && !choice.blocked && <PaymentLineFields choice={choice} line={line} money={money} onChange={(patch) => changeLine(choice.key, patch)} />}
                                    </ShadedRow>
                                );
                            })}
                        </ul>
                        {items.hasMore && (
                            <Button variant="secondary" size="sm" onClick={() => void items.showMore()} loading={items.loadingMore} disabled={items.loadingMore} id="erp-payment-form-more">
                                {t('erp.payments.showMore')}
                            </Button>
                        )}
                        <p className="text-sm tabular-nums text-content-muted" id="erp-payment-form-chosen">
                            {t('erp.payments.form.chosen', { count: String(form.lines.length) })}
                        </p>
                    </section>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-payment-form-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.payments.dismiss')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-payment-form-save">
                        {t(`erp.payments.form.save_${start.mode}`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

/** One chosen item: how much, to which verified account, and the text beside it. */
function PaymentLineFields({
    choice,
    line,
    money,
    onChange,
}: {
    choice: PaymentChoice;
    line: PaymentFormLine;
    money: (text: string) => string;
    onChange: (patch: Partial<PaymentFormLine>) => void;
}) {
    const t = useTranslations('modules');
    const payeeName = (p: PaymentChoice['payees'][number]) => [p.name, accountTailText(p.accountTail)].filter(Boolean).join(' · ');
    const payeeOptions = choice.payees.map((p) => ({ value: p.id, label: payeeName(p) }));
    const failed = choice.failed.map((f) => ({ value: f.instructionId, label: t('erp.payments.form.failedPayment', { amount: money(f.amount), state: t(`erp.payments.lineState.${f.state}`) }) }));
    const againOptions = [...failed, { value: '', label: t('erp.payments.form.notAgain') }];
    return (
        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
            <FormField label={t('erp.payments.form.amount')} required>
                <Input
                    id={`erp-payment-amount-${choice.key}`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={line.amount}
                    onChange={(e) => onChange({ amount: e.target.value })}
                    maxLength={20}
                />
            </FormField>
            {choice.payees.length > 1 || (choice.payees.length === 1 && choice.payees[0].id !== line.payeeId) ? (
                <FormField label={t('erp.payments.form.payee')} required>
                    <Combobox
                        hideSearch
                        id={`erp-payment-payee-${choice.key}`}
                        options={payeeOptions}
                        selected={payeeOptions.find((o) => o.value === line.payeeId) ?? null}
                        setSelected={(o) => onChange({ payeeId: o?.value ?? '' })}
                        placeholder={t('erp.payments.form.payeePlaceholder')}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            ) : (
                <div className="min-w-0 space-y-tight text-sm">
                    <p className="text-content-muted">{t('erp.payments.form.payee')}</p>
                    <p className="break-words text-content-default">{choice.payees[0] ? payeeName(choice.payees[0]) : '—'}</p>
                </div>
            )}
            <FormField label={t('erp.payments.form.remittance')} description={t('erp.payments.form.remittanceDesc')} className="md:col-span-2" required>
                <Input id={`erp-payment-text-${choice.key}`} value={line.remittance} onChange={(e) => onChange({ remittance: e.target.value })} maxLength={REMITTANCE_MAX} />
            </FormField>
            {failed.length > 0 && (
                <FormField label={t('erp.payments.form.again')} description={t('erp.payments.form.againDesc')} className="md:col-span-2">
                    <Combobox
                        hideSearch
                        id={`erp-payment-again-${choice.key}`}
                        options={againOptions}
                        selected={againOptions.find((o) => o.value === line.retryOfInstructionId) ?? null}
                        setSelected={(o) => onChange({ retryOfInstructionId: o?.value ?? '' })}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            )}
        </div>
    );
}
