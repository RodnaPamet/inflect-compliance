'use client';

/**
 * A match made by hand (Inflect Business P20.3): the open items one bank
 * transaction paid, and the lines beside them (a bank fee, a discount, money
 * kept on account, an exchange difference). The running difference shows what
 * is not explained yet, and a match is proposed only when it is zero. The
 * server checks the whole match again and its refusal is shown as it gave
 * it. One command id per opening, kept across retries, so a lost answer sent
 * again finds the match rather than proposing a second one.
 */
import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    bankAmountText,
    EMPTY_HAND_FORM,
    HAND_LINE_KINDS,
    handEntryDay,
    handMatchBody,
    handTotals,
    isZeroAmount,
    leftOpenAfter,
    needsRate,
    negatedText,
    startingItemAmount,
    startingLine,
    unsignedText,
    type BankMatchAnswer,
    type BankMovementCore,
    type HandForm,
    type HandItemLine,
    type HandLineKind,
    type HandMatchContext,
    type HandOpenItem,
    type HandOtherLine,
} from '@/lib/erp/bank-match-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { DialogError } from '../DialogError';

interface OpenItemWire extends Omit<HandOpenItem, 'open'> {
    owed: string;
}
interface AccountWire {
    code: string;
    label: string;
    restricted: boolean;
    requiredDimensions: string[];
}
interface PartyWire {
    id: string;
    legalName: string;
}

/** Pages of customers or suppliers read for their names. */
const PARTY_PAGES_MAX = 20;

async function readParties(url: (path: string) => string, path: '/erp/customers' | '/erp/suppliers'): Promise<PartyWire[]> {
    const found: PartyWire[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < PARTY_PAGES_MAX; page++) {
        const answer: { items: PartyWire[]; nextCursor: string | null } = await apiGet(url(`${path}?limit=100${cursor ? `&cursor=${cursor}` : ''}`));
        found.push(...answer.items);
        cursor = answer.nextCursor;
        if (!cursor) break;
    }
    return found;
}

/** The parties of the workspace, `CUSTOMER:<id>` or `SUPPLIER:<id>`; undefined until they are read. */
function useParties(open: boolean): ComboboxOption[] | undefined {
    const apiUrl = useTenantApiUrl();
    const [parties, setParties] = useState<ComboboxOption[]>();
    useEffect(() => {
        if (!open) return;
        let live = true;
        void Promise.all([readParties(apiUrl, '/erp/customers'), readParties(apiUrl, '/erp/suppliers')])
            .then(([customers, suppliers]) => {
                if (!live) return;
                setParties([
                    ...customers.map((c) => ({ value: `CUSTOMER:${c.id}`, label: c.legalName })),
                    ...suppliers.map((s) => ({ value: `SUPPLIER:${s.id}`, label: s.legalName })),
                ]);
            })
            // The items still show their documents without the names.
            .catch(() => live && setParties([]));
        return () => {
            live = false;
        };
    }, [open, apiUrl]);
    return parties;
}

export function HandMatchModal({
    bookId,
    movement,
    start,
    onClose,
    onDone,
}: {
    bookId: string;
    movement: BankMovementCore;
    /** What the form opens with; null keeps it closed. */
    start: HandForm | null;
    onClose: () => void;
    /** The match was proposed: its id. */
    onDone: (matchId: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const open = start !== null;
    const [form, setForm] = useState<HandForm>(EMPTY_HAND_FORM);
    const [commandId, setCommandId] = useState(() => newErpCommandId('erp-bank-match'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [opened, setOpened] = useState<HandForm | null>(null);

    if (start !== opened) {
        setOpened(start);
        if (start) {
            setForm(start);
            setCommandId(newErpCommandId('erp-bank-match'));
            setError(null);
        }
    }

    const at = (path: string) => (open ? `/erp/books/${bookId}${path}` : null);
    const book = useTenantSWR<{ periods: Array<{ periodCode: string; currency: string }> }>(at(''));
    const customerItems = useTenantSWR<{ items: OpenItemWire[] }>(at('/open-items?counterparty=CUSTOMER'));
    const supplierItems = useTenantSWR<{ items: OpenItemWire[] }>(at('/open-items?counterparty=SUPPLIER'));
    const plain = useTenantSWR<{ items: AccountWire[] }>(at('/accounts?kind=POSTING&controlKind=NONE'));
    const receivable = useTenantSWR<{ items: AccountWire[] }>(at('/accounts?kind=POSTING&controlKind=RECEIVABLE'));
    const payable = useTenantSWR<{ items: AccountWire[] }>(at('/accounts?kind=POSTING&controlKind=PAYABLE'));
    const parties = useParties(open);

    // What an item has open, signed as cash: a customer pays in, a supplier is paid out.
    const items = useMemo(() => {
        const all: HandOpenItem[] = [
            ...(customerItems.data?.items ?? []).map((i) => ({ ...i, open: i.owed })),
            ...(supplierItems.data?.items ?? []).map((i) => ({ ...i, open: negatedText(i.owed) })),
        ];
        return new Map(all.map((i) => [i.id, i]));
    }, [customerItems.data, supplierItems.data]);

    const entryDay = handEntryDay(form, movement.bookingDay, items);
    const bookCurrency = book.data?.periods.find((p) => p.periodCode === entryDay.slice(0, 7))?.currency ?? null;
    const ctx: HandMatchContext = { movement, bookCurrency: bookCurrency ?? movement.currency, items };
    const foreign = needsRate(ctx);
    const totals = handTotals(form, ctx);
    const money = (text: string) => bankAmountText(text, ctx.bookCurrency, locale);

    const partyName = (key: string) => parties?.find((p) => p.value === key)?.label ?? null;
    const itemLabel = (item: HandOpenItem) =>
        [item.documentRef ?? t('erp.bankWork.transactions.noDocument'), partyName(`${item.counterparty}:${item.counterpartyId}`), money(item.open)].filter(Boolean).join(' · ');
    // Undefined while either list is being read, so the picker says it is reading rather than that nothing is open.
    const itemsReading = customerItems.isLoading || supplierItems.isLoading;
    const itemOptions: ComboboxOption[] = [...items.values()]
        .filter((i) => i.currency === ctx.bookCurrency && !isZeroAmount(i.open) && !form.items.some((l) => l.openItemId === i.id))
        .map((i) => ({ value: i.id, label: itemLabel(i) }));
    const kindOptions: ComboboxOption[] = HAND_LINE_KINDS.filter((k) => k !== 'FX_DIFFERENCE' || foreign).map((k) => ({
        value: k,
        label: t(`erp.bankWork.transactions.lineKind.${k}`),
    }));
    const directionOptions: ComboboxOption[] = (['IN', 'OUT'] as const).map((d) => ({ value: d, label: t(`erp.bankWork.transactions.direction.${d}`) }));
    const accountOptions = (line: HandOtherLine): ComboboxOption[] | undefined => {
        const source = line.kind !== 'ON_ACCOUNT' ? plain : line.party.startsWith('SUPPLIER') ? payable : receivable;
        if (source.isLoading) return undefined;
        return (source.data?.items ?? [])
            .filter((a) => !a.restricted && a.requiredDimensions.length === 0)
            .map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` }));
    };

    // A correction takes the refusal back: it was about the form as it stood.
    const edit = (next: (current: HandForm) => HandForm) => {
        setForm(next);
        setError(null);
    };
    const change = (patch: Partial<HandForm>) => edit((current) => ({ ...current, ...patch }));
    const changeItem = (index: number, patch: Partial<HandItemLine>) =>
        edit((current) => ({ ...current, items: current.items.map((l, i) => (i === index ? { ...l, ...patch } : l)) }));
    const changeOther = (index: number, patch: Partial<HandOtherLine>) =>
        edit((current) => ({ ...current, others: current.others.map((l, i) => (i === index ? { ...l, ...patch } : l)) }));

    async function submit() {
        const built = handMatchBody(form, ctx, commandId);
        if (!built.ok) {
            setError(t(`erp.bankWork.transactions.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<BankMatchAnswer>(apiUrl(`/erp/books/${bookId}/bank-matches`), built.body, t('erp.bankWork.transactions.proposeFailed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone(result.body.match.id);
    }

    const title = t('erp.bankWork.transactions.byHand');
    const description = t('erp.bankWork.transactions.byHandDesc', { amount: bankAmountText(unsignedText(movement.remaining), movement.currency, locale) });
    return (
        <Modal
            showModal={open}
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
                    {book.data && !bookCurrency && (
                        <InlineNotice variant="warning" id="erp-bank-hand-no-period">
                            {t('erp.bankWork.transactions.periodMissing')}
                        </InlineNotice>
                    )}
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField
                            label={t('erp.bankWork.transactions.amountToMatch', { currency: movement.currency })}
                            description={t('erp.bankWork.transactions.amountToMatchDesc')}
                        >
                            <Input
                                id="erp-bank-hand-amount"
                                inputMode="decimal"
                                autoComplete="off"
                                placeholder={unsignedText(movement.remaining)}
                                value={form.amount}
                                onChange={(e) => change({ amount: e.target.value })}
                                maxLength={20}
                            />
                        </FormField>
                        {foreign && (
                            <FormField label={t('erp.bankWork.transactions.rate')} description={t('erp.bankWork.transactions.rateDesc', { currency: ctx.bookCurrency })} required>
                                <Input
                                    id="erp-bank-hand-rate"
                                    inputMode="decimal"
                                    autoComplete="off"
                                    value={form.rate}
                                    onChange={(e) => change({ rate: e.target.value })}
                                    maxLength={20}
                                />
                            </FormField>
                        )}
                    </div>

                    <section className="space-y-default">
                        <Heading level={3}>{t('erp.bankWork.transactions.itemsPaid')}</Heading>
                        <ol className="space-y-compact">
                            {form.items.map((line, index) => {
                                const item = items.get(line.openItemId);
                                const left = item ? leftOpenAfter(item, line.amount) : null;
                                const name = item?.documentRef ?? t('erp.bankWork.transactions.noDocument');
                                return (
                                    <ShadedRow as="li" key={line.openItemId} padding="none" className="space-y-compact p-default" data-testid="erp-bank-hand-item">
                                        <p className="break-words text-sm text-content-default">
                                            {item ? itemLabel(item) : name}
                                            {item?.dueDay && <span className="text-content-muted"> · {t('erp.bankWork.transactions.due', { day: formatDate(item.dueDay) })}</span>}
                                        </p>
                                        <div className="flex flex-wrap items-end gap-compact">
                                            <FormField label={t('erp.bankWork.transactions.amountPaid', { currency: ctx.bookCurrency })} className="min-w-0 flex-1" required>
                                                <Input
                                                    id={`erp-bank-hand-item-amount-${index}`}
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    value={line.amount}
                                                    onChange={(e) => changeItem(index, { amount: e.target.value })}
                                                    maxLength={20}
                                                />
                                            </FormField>
                                            <Button
                                                variant="ghost"
                                                onClick={() => change({ items: form.items.filter((_, i) => i !== index) })}
                                                aria-label={t('erp.bankWork.transactions.removeNamed', { name })}
                                            >
                                                {t('erp.bankWork.transactions.remove')}
                                            </Button>
                                        </div>
                                        <p className="text-xs tabular-nums text-content-muted first-letter:uppercase">
                                            {left === null
                                                ? t('erp.bankWork.transactions.need.itemTooMuch')
                                                : isZeroAmount(left)
                                                  ? t('erp.bankWork.transactions.leavesNothing')
                                                  : t('erp.bankWork.transactions.leavesOpen', { amount: money(unsignedText(left)) })}
                                        </p>
                                    </ShadedRow>
                                );
                            })}
                        </ol>
                        <FormField label={t('erp.bankWork.transactions.addItem')}>
                            <Combobox
                                id="erp-bank-hand-add-item"
                                options={itemsReading ? undefined : itemOptions}
                                selected={null}
                                setSelected={(option) => {
                                    const item = option ? items.get(option.value) : undefined;
                                    if (item) change({ items: [...form.items, { openItemId: item.id, amount: startingItemAmount(item, form, ctx) }] });
                                }}
                                placeholder={t('erp.bankWork.transactions.addItemPlaceholder')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    </section>

                    <section className="space-y-default">
                        <Heading level={3}>{t('erp.bankWork.transactions.otherLines')}</Heading>
                        <ol className="space-y-compact">
                            {form.others.map((line, index) => {
                                const accountChoices = accountOptions(line);
                                const name = t(`erp.bankWork.transactions.lineKind.${line.kind}`);
                                return (
                                    <ShadedRow as="li" key={index} padding="none" className="space-y-compact p-default" data-testid="erp-bank-hand-line">
                                        <div className="flex flex-wrap items-center justify-between gap-compact">
                                            <p className="text-sm font-medium text-content-emphasis">{name}</p>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => change({ others: form.others.filter((_, i) => i !== index) })}
                                                aria-label={t('erp.bankWork.transactions.removeNamed', { name })}
                                            >
                                                {t('erp.bankWork.transactions.remove')}
                                            </Button>
                                        </div>
                                        <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                                            {line.kind === 'ON_ACCOUNT' && (
                                                <FormField label={t('erp.bankWork.transactions.party')} required>
                                                    <Combobox
                                                        id={`erp-bank-hand-line-party-${index}`}
                                                        options={parties}
                                                        selected={parties?.find((p) => p.value === line.party) ?? null}
                                                        setSelected={(o) => changeOther(index, { party: o?.value ?? '', accountCode: '' })}
                                                        matchTriggerWidth
                                                        buttonProps={{ className: 'w-full' }}
                                                        caret
                                                    />
                                                </FormField>
                                            )}
                                            <FormField label={t('erp.bankWork.transactions.ledgerAccount')} required>
                                                <Combobox
                                                    id={`erp-bank-hand-line-account-${index}`}
                                                    options={accountChoices}
                                                    selected={accountChoices?.find((o) => o.value === line.accountCode) ?? null}
                                                    setSelected={(o) => changeOther(index, { accountCode: o?.value ?? '' })}
                                                    matchTriggerWidth
                                                    buttonProps={{ className: 'w-full' }}
                                                    caret
                                                />
                                            </FormField>
                                            <FormField label={t('erp.bankWork.transactions.directionLabel')} required>
                                                <Combobox
                                                    hideSearch
                                                    id={`erp-bank-hand-line-direction-${index}`}
                                                    options={directionOptions}
                                                    selected={directionOptions.find((o) => o.value === line.direction) ?? null}
                                                    setSelected={(o) => changeOther(index, { direction: o?.value === 'OUT' ? 'OUT' : 'IN' })}
                                                    matchTriggerWidth
                                                    buttonProps={{ className: 'w-full' }}
                                                    caret
                                                />
                                            </FormField>
                                            <FormField label={t('erp.bankWork.transactions.lineAmount', { currency: ctx.bookCurrency })} required>
                                                <Input
                                                    id={`erp-bank-hand-line-amount-${index}`}
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    value={line.amount}
                                                    onChange={(e) => changeOther(index, { amount: e.target.value })}
                                                    maxLength={20}
                                                />
                                            </FormField>
                                        </div>
                                    </ShadedRow>
                                );
                            })}
                        </ol>
                        <FormField label={t('erp.bankWork.transactions.addLine')} description={t('erp.bankWork.transactions.addLineDesc')}>
                            <Combobox
                                hideSearch
                                id="erp-bank-hand-add-line"
                                options={kindOptions}
                                selected={null}
                                setSelected={(o) => {
                                    if (o) change({ others: [...form.others, startingLine(o.value as HandLineKind, form, ctx)] });
                                }}
                                placeholder={t('erp.bankWork.transactions.addLinePlaceholder')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    </section>

                    <section className="space-y-default">
                        <Heading level={3}>{t('erp.bankWork.transactions.details')}</Heading>
                        <FormField label={t('erp.bankWork.transactions.entryDay')} description={t('erp.bankWork.transactions.entryDayDesc', { day: formatDate(entryDay) })}>
                            <DatePicker
                                id="erp-bank-hand-entry-day"
                                className="w-full"
                                align="start"
                                value={parseYMD(form.entryDay)}
                                onChange={(next) => change({ entryDay: toYMD(next) ?? '' })}
                            />
                        </FormField>
                        <FormField label={t('erp.bankWork.transactions.fiscalReceipt')} description={t('erp.bankWork.transactions.fiscalReceiptDesc')}>
                            <Input id="erp-bank-hand-receipt" value={form.fiscalReceiptRef} onChange={(e) => change({ fiscalReceiptRef: e.target.value })} maxLength={60} />
                        </FormField>
                        <FormField label={t('erp.bankWork.transactions.note')}>
                            <Textarea id="erp-bank-hand-note" value={form.note} onChange={(e) => change({ note: e.target.value })} maxLength={1000} rows={2} />
                        </FormField>
                    </section>
                </div>
            </Modal.Body>
            {/* Outside the scrolling form: the difference decides whether the match can be proposed. */}
            <div aria-live="polite" id="erp-bank-hand-totals" className="shrink-0 border-t border-border-subtle px-5 py-3">
                {totals ? (
                    <dl className="flex flex-wrap justify-between gap-x-default gap-y-tight text-sm tabular-nums">
                        {(['cash', 'paid', 'difference'] as const).map((key) => (
                            <div key={key} className="min-w-0">
                                <dt className="text-content-muted">{t(`erp.bankWork.transactions.total.${key}`)}</dt>
                                <dd className={key === 'difference' && !totals.balanced ? 'font-medium text-content-warning' : 'font-medium text-content-emphasis'}>
                                    {money(totals[key])}
                                </dd>
                            </div>
                        ))}
                    </dl>
                ) : (
                    <p className="text-sm text-content-muted">{t(foreign ? 'erp.bankWork.transactions.need.rate' : 'erp.bankWork.transactions.need.amount')}</p>
                )}
                {totals && !totals.balanced && <p className="mt-1 text-xs text-content-muted">{t('erp.bankWork.transactions.need.balance')}</p>}
            </div>
            {error && <DialogError id="erp-bank-hand-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.bankWork.transactions.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={() => void submit()}
                        disabled={saving || !bookCurrency || !totals?.balanced}
                        loading={saving}
                        id="erp-bank-hand-propose"
                    >
                        {t('erp.bankWork.transactions.propose')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
