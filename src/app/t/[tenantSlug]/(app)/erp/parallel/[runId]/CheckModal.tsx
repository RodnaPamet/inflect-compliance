'use client';

/**
 * Enter what the former system says of one area of the month (Inflect Business
 * P27.2). The dialog asks for every line the comparison needs; ERP's side is
 * read by the server when it is sent. A blank line is never read as a zero, so
 * the person writes the zeros, or has them written with one button.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { isCloseRef } from '@/lib/erp/close/close-ui';
import { isParallelLine, isPayrollCheck, mayStateNone, parallelLineCodes, parallelTakesAccounts, pastedFigures, type ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { currenciesIn, formerFigure, formerLinesOf, hasCurrencyLines, linesToAsk, parallelLineName, typedFigure, type ParallelCheckWire, type ParallelRunWire } from '@/lib/erp/cutover/parallel-ui';
import { CloseFormModal } from '../../close/CloseFormModal';
import { ChoiceField } from '../../close/fields';
import { ReferenceField } from '../ReferenceField';
import { useParallelSend } from '../use-parallel-send';

export function CheckModal({ path, kind, month, previous, payRuns, onClose, onStale, onDone }: {
    path: string;
    kind: ParallelCheckKind;
    month: string;
    /** The comparison made before, whose figures are offered again. */
    previous: ParallelCheckWire | undefined;
    /** The approved pay runs a second look can be about; empty for every other comparison. */
    payRuns: ParallelRunWire['payRuns'];
    onClose: () => void;
    onStale: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const kept = useMemo(() => formerLinesOf(previous), [previous]);
    const [currencies, setCurrencies] = useState(() => currenciesIn(kept.map((l) => l.lineCode)));
    const [currency, setCurrency] = useState('');
    const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(kept.map((l) => [l.lineCode, typedFigure(l.lineCode, l.amount)])));
    const takesAccounts = parallelTakesAccounts(kind);
    const [accounts, setAccounts] = useState(() =>
        kept.filter((l) => takesAccounts && !parallelLineCodes(kind).includes(l.lineCode)).map((l) => `${l.lineCode}\t${typedFigure(l.lineCode, l.amount)}`).join('\n'));
    const [reference, setReference] = useState('');
    const [none, setNone] = useState(false);
    // The month's own run is what the server compares when none is named.
    const [payRunId, setPayRunId] = useState(() => payRuns.find((r) => r.periodCode === month)?.id ?? '');
    const { saving, error, send } = useParallelSend(onStale);

    const asked = linesToAsk(kind, currencies);
    const stated = asked.map((code) => ({ lineCode: code, figure: formerFigure(code, typed[code] ?? '') }));
    const blank = asked.filter((code) => (typed[code] ?? '').trim() === '');
    const pasted = takesAccounts && accounts.trim() !== '' ? pastedFigures(accounts) : [];
    const unknown = (pasted ?? []).filter((p) => !isParallelLine(kind, p.lineCode)).map((p) => p.lineCode);
    // A month with no sales or no purchases is compared too, once a person says so.
    const asksNone = mayStateNone(kind) && stated.every((l) => l.figure !== null && /^0*(\.0*)?$/.test(l.figure));
    const accountsWrong = pasted === null ? t('erp.parallel.check.accountsWrong') : unknown.length > 0 ? t('erp.parallel.check.accountsUnknown', { names: unknown.slice(0, 5).join(', ') }) : undefined;
    const newCurrency = currency.trim().toUpperCase();
    const mayAdd = /^[A-Z]{3}$/.test(newCurrency) && newCurrency !== 'EUR' && !currencies.includes(newCurrency);
    const ready = stated.every((l) => l.figure !== null) && !accountsWrong && (!takesAccounts || (pasted?.length ?? 0) > 0) && (!asksNone || none) && isCloseRef(reference) && (payRuns.length === 0 || payRunId !== '');

    async function submit() {
        const receipt = await send<{ variances: unknown[] }>(`${path}/checks`, { checkKind: kind, former: [...stated, ...(pasted ?? [])], evidenceReference: reference.trim(), ...(asksNone ? { statedNone: true } : {}), ...(payRunId ? { payRunId } : {}) });
        if (receipt) onDone(receipt.variances.length === 0 ? t('erp.parallel.check.doneAgrees') : t('erp.parallel.check.doneDiffers', { count: receipt.variances.length }));
    }

    return (
        <CloseFormModal
            id="erp-parallel-check-form"
            title={t('erp.parallel.check.title', { name: t(`erp.parallel.kind.${kind}`) })}
            description={t('erp.parallel.check.description', { month })}
            confirmLabel={t('erp.parallel.check.confirm')}
            disabled={!ready}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <p className="text-sm text-content-muted">{t(`erp.parallel.kindAbout.${kind}`)}</p>
            {isPayrollCheck(kind) && <InlineNotice variant="info">{t('erp.parallel.check.payNotKept')}</InlineNotice>}
            {payRuns.length > 0 && (
                <ChoiceField
                    id="erp-parallel-check-pay-run"
                    label={t('erp.parallel.check.payRun')}
                    description={t('erp.parallel.check.payRunHint')}
                    options={payRuns.map((r) => ({ value: r.id, label: t('erp.parallel.check.payRunName', { no: r.runNumber, month: r.periodCode }) }))}
                    value={payRunId}
                    onChange={setPayRunId}
                />
            )}
            {asked.length > 0 && (
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    {asked.map((code) => {
                        const value = typed[code] ?? '';
                        const label = parallelLineName((k, v) => t(k, v as never), code);
                        return (
                            <FormField key={code} label={label} required error={value.trim() !== '' && formerFigure(code, value) === null ? t(code.endsWith('.COUNT') ? 'erp.parallel.check.countWrong' : code.endsWith('.BP') ? 'erp.parallel.check.shareWrong' : 'erp.parallel.check.amountWrong') : undefined}>
                                <Input id={`erp-parallel-line-${code}`} inputMode="decimal" autoComplete="off" value={value} onChange={(e) => setTyped((s) => ({ ...s, [code]: e.target.value }))} />
                            </FormField>
                        );
                    })}
                </div>
            )}
            {blank.length > 0 && (
                <div className="space-y-tight">
                    <p className="text-sm text-content-muted">{t('erp.parallel.check.blank', { count: blank.length })}</p>
                    <Button variant="secondary" size="sm" onClick={() => setTyped((s) => ({ ...s, ...Object.fromEntries(blank.map((code) => [code, '0'])) }))} id="erp-parallel-check-zeros">
                        {t('erp.parallel.check.zeros')}
                    </Button>
                </div>
            )}
            {asksNone && (
                <label className="flex cursor-pointer items-start gap-tight text-sm text-content-emphasis" htmlFor="erp-parallel-check-none">
                    <Checkbox id="erp-parallel-check-none" size="sm" checked={none} onCheckedChange={(on) => setNone(on === true)} />
                    {t(`erp.parallel.check.none.${kind}`)}
                </label>
            )}
            {hasCurrencyLines(kind) && (
                <div className="flex flex-wrap items-end gap-compact">
                    <FormField label={t('erp.parallel.check.currency')} description={t('erp.parallel.check.currencyHint')} className="min-w-0 flex-1 basis-48">
                        <Input id="erp-parallel-check-currency" value={currency} maxLength={3} autoComplete="off" onChange={(e) => setCurrency(e.target.value)} />
                    </FormField>
                    <Button
                        variant="secondary"
                        disabled={!mayAdd}
                        onClick={() => {
                            setCurrencies((s) => [...s, newCurrency]);
                            setCurrency('');
                        }}
                        id="erp-parallel-check-currency-add"
                    >
                        {t('erp.parallel.check.currencyAdd')}
                    </Button>
                    {currencies.map((c) => (
                        <Button key={c} variant="ghost" size="sm" onClick={() => setCurrencies((s) => s.filter((x) => x !== c))}>
                            {t('erp.parallel.check.currencyDrop', { currency: c })}
                        </Button>
                    ))}
                </div>
            )}
            {takesAccounts && (
                <FormField label={t('erp.parallel.check.accounts')} description={t('erp.parallel.check.accountsHint')} required error={accountsWrong}>
                    <Textarea id="erp-parallel-check-accounts" rows={8} value={accounts} spellCheck={false} onChange={(e) => setAccounts(e.target.value)} />
                </FormField>
            )}
            <ReferenceField id="erp-parallel-check-document" hint={t('erp.parallel.check.documentHint')} value={reference} onChange={setReference} />
        </CloseFormModal>
    );
}
