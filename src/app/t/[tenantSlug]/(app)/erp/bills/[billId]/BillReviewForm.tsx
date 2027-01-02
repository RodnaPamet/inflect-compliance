'use client';

/**
 * The check a second person makes of a bill: its figures against the file.
 * What was read off the file is filled in; the total is compared with the
 * rows as they are typed, by the server's own arithmetic, and everything
 * unusual is a sentence to tick.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import {
    approvalBody, BILL_CURRENCIES, billPath, billProblem, billTotals, defaultAccount, draftOf, dueDayBy, flagGroups, inEuro, needsRate, readNothing,
    type AccountChoice, type BillDraft, type BillFieldName, type BillWire,
} from '@/lib/erp/bills-ui';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { RateProposal } from '../../_shared/RateProposal';
import { SheetSection } from '../../_shared/RecordSheet';
import { SelectField } from '../../_shared/SelectField';
import { useDocAct, type DocRefusal } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';
import { DayField } from '../../tax/fields';
import { APPROVE_REFUSALS, fieldOf } from '../refusals';
import { BillAmounts } from './BillAmounts';

const CURRENCIES = BILL_CURRENCIES.map((c) => ({ value: c, label: c }));
const NO_RATE = { eurRate: '', eurRateDay: '', eurRateSource: 'TYPED' } as const;
/** What the server calls a field this form names differently. */
const FIELD_ALIAS: Record<string, BillFieldName> = { acknowledgedFlags: 'flags' };
const FIELDS: readonly BillFieldName[] = ['billNumber', 'documentDay', 'dueDay', 'currency', 'eurRate', 'eurRateDay', 'lines', 'total', 'iban', 'expenseAccountCode', 'flags'];

export function BillReviewForm({ bill, accounts, onDone, onStale }: {
    bill: BillWire;
    accounts: AccountChoice[];
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const href = useTenantHref();
    const [draft, setDraft] = useState<BillDraft>(() => draftOf(bill, defaultAccount(accounts, '602')));
    const [flags, setFlags] = useState<ReadonlySet<string>>(() => new Set(bill.captureFlags));
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
    const [wrong, setWrong] = useState<BillFieldName | null>(null);
    const [twinId, setTwinId] = useState<string | null>(null);

    const explain = useCallback(
        (refusal: DocRefusal): string | null => {
            if (refusal.reason === 'ERP_BILL_FLAGS_UNACKNOWLEDGED') {
                const named = Array.isArray(refusal.details?.flags) ? (refusal.details.flags as string[]) : [];
                setFlags((have) => new Set([...have, ...named]));
                setWrong('flags');
                return null;
            }
            if (refusal.reason === 'ERP_BILL_DUPLICATE') {
                setTwinId(typeof refusal.details?.billId === 'string' ? refusal.details.billId : null);
                return null;
            }
            const named = refusal.reason === 'ERP_BILL_IBAN_INVALID' ? 'iban' : fieldOf(refusal);
            const field = named === null ? undefined : FIELD_ALIAS[named] ?? FIELDS.find((f) => f === named);
            if (!field) return null;
            setWrong(field);
            return refusal.reason === 'ERP_FIELD_INVALID' ? t(`erp.bills.review.fix.${field}`) : null;
        },
        [t],
    );
    const act = useDocAct('bill-approve', APPROVE_REFUSALS, { onStale, explain });

    const change = (part: Partial<BillDraft>) => {
        setDraft((d) => ({ ...d, ...part }));
        setWrong(null);
        act.setError(null);
    };
    const groups = useMemo(() => flagGroups(flags, bill.reading), [flags, bill.reading]);
    const totals = billTotals(draft);
    const euro = totals && draft.currency !== 'EUR' ? inEuro(totals.priced.grossMinor, draft.currency, draft.eurRate) : null;
    const errorOf = (field: BillFieldName) => (wrong === field ? t(`erp.bills.review.fix.${field}`) : undefined);

    const submit = async () => {
        const problem = billProblem(draft, [...flags], ticked);
        setWrong(problem);
        if (problem) return act.setError(t(`erp.bills.review.fix.${problem}`));
        if (await act.send(`${billPath(bill.id)}/approve`, approvalBody(draft, bill.version, ticked))) onDone();
    };

    return (
        <SheetSection id="erp-bill-review" title={t('erp.bills.review.title')} hint={t(readNothing(bill.reading) ? 'erp.bills.review.hintUnread' : 'erp.bills.review.hintRead')}>
            {bill.duplicateOfBillId && (
                <InlineNotice variant="warning" id="erp-bill-twin">
                    {t('erp.bills.review.twin')}{' '}
                    <Link href={href(`/erp/bills/${bill.duplicateOfBillId}`)} prefetch={false} className="underline">
                        {t('erp.bills.review.openTwin')}
                    </Link>
                </InlineNotice>
            )}
            <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                <FormField label={t('erp.bills.field.billNumber')} required error={errorOf('billNumber')}>
                    <Input id="erp-bill-number" value={draft.billNumber} maxLength={40} onChange={(e) => change({ billNumber: e.target.value })} />
                </FormField>
                <DayField
                    id="erp-bill-day"
                    label={t('erp.bills.field.documentDay')}
                    value={draft.documentDay}
                    onChange={(documentDay) =>
                        change({
                            documentDay,
                            ...(draft.dueDayChosen ? {} : { dueDay: dueDayBy(documentDay, bill.supplier?.paymentTermsDays) }),
                            // A rate taken for another day is not this day's.
                            ...(draft.eurRateSource === 'ECB' ? NO_RATE : {}),
                        })
                    }
                />
                <DayField
                    id="erp-bill-due"
                    label={t('erp.bills.field.dueDay')}
                    description={bill.supplier ? t('erp.bills.review.dueHint', { count: bill.supplier.paymentTermsDays }) : undefined}
                    value={draft.dueDay}
                    before={draft.documentDay || undefined}
                    onChange={(dueDay) => change({ dueDay, dueDayChosen: true })}
                />
                <SelectField id="erp-bill-currency" label={t('erp.bills.field.currency')} options={CURRENCIES} value={draft.currency} onChange={(currency) => currency && change({ currency, ...(currency === draft.currency ? {} : NO_RATE) })} required search />
                {needsRate(draft.currency) && (
                    <>
                        <FormField label={t('erp.bills.field.eurRate', { currency: draft.currency })} required hint={t('erp.bills.review.rateHint')} error={errorOf('eurRate')}>
                            <Input id="erp-bill-rate" inputMode="decimal" value={draft.eurRate} onChange={(e) => change({ eurRate: e.target.value, eurRateSource: 'TYPED' })} />
                        </FormField>
                        <DayField id="erp-bill-rate-day" label={t('erp.bills.field.eurRateDay')} value={draft.eurRateDay} onChange={(eurRateDay) => change({ eurRateDay, eurRateSource: 'TYPED' })} />
                        <RateProposal
                            id="erp-bill-rate"
                            currency={draft.currency}
                            day={draft.eurRateDay || draft.documentDay}
                            taken={draft.eurRateSource === 'ECB'}
                            onTake={(rate) => change({ eurRate: rate.unitsPerEuro, eurRateDay: rate.rateDay, eurRateSource: 'ECB' })}
                        />
                    </>
                )}
            </div>

            <BillAmounts draft={draft} totals={totals} linesError={errorOf('lines')} totalError={errorOf('total')} onChange={change} />
            {euro !== null && (
                <p className="text-sm text-content-muted" id="erp-bill-euro">
                    {t('erp.bills.review.inEuro')}: <span className="tabular-nums text-content-default">{salesMoneyText(euro, 'EUR', locale)}</span>
                </p>
            )}

            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <FormField label={t('erp.bills.field.iban')} hint={t('erp.bills.review.ibanHint')} error={errorOf('iban')}>
                    <Input id="erp-bill-iban" value={draft.iban} maxLength={50} onChange={(e) => change({ iban: e.target.value })} />
                </FormField>
                <SelectField
                    id="erp-bill-expense"
                    label={t('erp.bills.field.expenseAccountCode')}
                    hint={t('erp.bills.review.expenseHint')}
                    options={accounts}
                    value={draft.expenseAccountCode}
                    onChange={(expenseAccountCode) => change({ expenseAccountCode })}
                    required
                    search
                />
            </div>

            {groups.length > 0 && (
                <div role="group" aria-labelledby="erp-bill-flags-title" className="space-y-compact" id="erp-bill-flags">
                    <p className="text-sm font-medium text-content-default" id="erp-bill-flags-title">{t('erp.bills.review.flagsTitle')}</p>
                    {groups.map((group) => (
                        <label key={group.id} className="flex items-start gap-compact text-sm text-content-default">
                            <Checkbox
                                id={`erp-bill-flag-${group.id}`}
                                checked={group.flags.every((f) => ticked.has(f))}
                                onCheckedChange={(on) => {
                                    setWrong(null);
                                    act.setError(null);
                                    setTicked((have) => {
                                        const next = new Set(have);
                                        for (const f of group.flags) if (on) next.add(f); else next.delete(f);
                                        return next;
                                    });
                                }}
                            />
                            <span>{t(`erp.bills.flag.${group.id}`)}</span>
                        </label>
                    ))}
                </div>
            )}

            {act.error && (
                <div className="space-y-tight" role="alert" id="erp-bill-review-error">
                    <p className="text-sm text-content-error">{act.error}</p>
                    {twinId && (
                        <Link href={href(`/erp/bills/${twinId}`)} prefetch={false} className="text-sm text-content-emphasis underline" id="erp-bill-review-twin">
                            {t('erp.bills.review.openTwin')}
                        </Link>
                    )}
                </div>
            )}
            <Button variant="primary" onClick={() => void submit()} loading={act.saving} disabled={act.saving} id="erp-bill-approve">
                {t('erp.bills.review.confirm')}
            </Button>
        </SheetSection>
    );
}
