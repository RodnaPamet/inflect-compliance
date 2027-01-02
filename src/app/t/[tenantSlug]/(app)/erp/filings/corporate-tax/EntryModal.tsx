'use client';

/**
 * Stating one amount of the year with the paper behind it (Inflect Business
 * P19): an adjustment on a line of the return, a loss of an earlier year, or
 * an advance paid for a month. The form asks for what the server requires of
 * that kind and nothing else.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CIT_MONTHS, citAmountInput, citEntriesPath, citLossYears, isCitAmount, isCitFigure } from '@/lib/erp/cit/cit-ui';
import { factMinor, type CitEntryKind } from '@/lib/erp/cit/contract';
import { CIT_EXPENSE_KINDS } from '@/lib/erp/cit/expense-tax';
import { CIT_ROW_OF, CIT_STATED_ROWS } from '@/lib/erp/cit/rows';
import { isCloseRef } from '@/lib/erp/close/close-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { isStatementSha, statementSha } from '@/lib/erp/statements/statements-ui';
import { CitFormModal } from './CitFormModal';
import type { CitPageProps } from './CorporateTaxClient';
import { AmountField, CheckLine, ChoiceField, DayField } from './fields';
import { useCitSend } from './use-cit-send';
import { useRowLabel } from './use-row-label';

const EXPLANATION_MAX = 1000;

export function EntryModal({
    entryKind,
    bookId,
    year,
    data,
    today,
    currency,
    onClose,
    onDone,
    onStale,
}: CitPageProps & { entryKind: CitEntryKind; onClose: () => void; onDone: (message: string) => void; onStale: () => void }) {
    const t = useTranslations('modules.erp.corporateTax');
    const labelOf = useRowLabel();
    // One per opening, so sending the same amount again after no answer adds it once.
    const [commandId] = useState(() => newErpCommandId('cit-entry'));
    const [entryCode, setCode] = useState('');
    const [amount, setAmount] = useState('');
    const [used, setUsed] = useState('');
    const [occurredOn, setDay] = useState('');
    const [proofRef, setRef] = useState('');
    const [proofSha256, setSha] = useState('');
    const [explanation, setExplanation] = useState('');
    const [addition, setAddition] = useState(false);
    const { saving, error, send } = useCitSend(onStale);

    const taken = useMemo(
        () => new Set(data.entries.filter((e) => e.entryStatus === 'ACTIVE' && e.entryKind === entryKind && entryKind !== 'ADJUSTMENT').map((e) => e.entryCode)),
        [data.entries, entryKind],
    );
    const options = useMemo(() => {
        if (entryKind === 'ADJUSTMENT') {
            return CIT_STATED_ROWS.map((r) => ({ value: r.code, label: `${labelOf(r.code, r.label)} · ${t(`columnShort.${r.column}`)} · ${r.code}` }));
        }
        if (entryKind === 'EXPENSE_TAX') return CIT_EXPENSE_KINDS.map((k) => ({ value: k, label: t(`expenseKind.${k}`) })).filter((o) => !taken.has(o.value));
        const codes = entryKind === 'LOSS' ? citLossYears(Number(year)).map((y) => ({ value: y, label: y })) : CIT_MONTHS.map((m) => ({ value: m, label: t(`part.${m}`) }));
        return codes.filter((o) => !taken.has(o.value));
    }, [entryKind, labelOf, t, taken, year]);

    const rule = entryKind === 'ADJUSTMENT' ? CIT_ROW_OF.get(entryCode) : undefined;
    const onTop = rule?.stated === 'ADDITION';
    const zeroAnswers = rule?.zeroAnswers === true;
    const usedMinor = factMinor(citAmountInput(used));
    const amountMinor = factMinor(citAmountInput(amount));
    const takesUsed = entryKind === 'LOSS' || entryKind === 'EXPENSE_TAX';
    const usedTooHigh = takesUsed && usedMinor !== null && amountMinor !== null && BigInt(usedMinor) > BigInt(amountMinor);
    const shaWrong = proofSha256.trim() !== '' && !isStatementSha(proofSha256);
    const refWrong = proofRef.trim() !== '' && !isCloseRef(proofRef);
    const complete =
        entryCode !== '' &&
        isCitAmount(amount, zeroAnswers) &&
        isCloseRef(proofRef) &&
        !shaWrong &&
        (!takesUsed || (isCitFigure(used) && !usedTooHigh)) &&
        (entryKind !== 'ADVANCE' || occurredOn !== '') &&
        (entryKind !== 'ADJUSTMENT' || explanation.trim() !== '') &&
        (!onTop || addition);

    const submit = async () => {
        const answer = await send(citEntriesPath, {
            bookId,
            taxYear: Number(year),
            entryKind,
            entryCode,
            amount: citAmountInput(amount),
            ...(takesUsed ? { used: citAmountInput(used) } : {}),
            ...(entryKind === 'ADVANCE' ? { occurredOn } : {}),
            proofRef: proofRef.trim(),
            ...(proofSha256.trim() ? { proofSha256: statementSha(proofSha256) } : {}),
            ...(explanation.trim() ? { explanation: explanation.trim() } : {}),
            ...(onTop ? { addition: true } : {}),
            commandId,
        });
        if (answer) onDone(t(`entries.${entryKind}.added`));
    };
    return (
        <CitFormModal
            id="erp-cit-entry-form"
            title={t(`entries.${entryKind}.formTitle`)}
            description={t(`entries.${entryKind}.formDesc`, { year })}
            confirmLabel={t(`entries.${entryKind}.confirm`)}
            disabled={!complete}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-cit-entry-code"
                label={t(`entries.${entryKind}.code`)}
                options={options}
                value={entryCode}
                onChange={(next) => {
                    setCode(next);
                    setAddition(false);
                }}
                search={entryKind === 'ADJUSTMENT'}
            />
            {onTop && <CheckLine id="erp-cit-entry-addition" label={t('entry.addition')} hint={t('entry.additionHint')} checked={addition} onChange={setAddition} />}
            <AmountField
                id="erp-cit-entry-amount"
                kind={zeroAnswers ? 'entryOrZero' : 'entry'}
                label={t(`entries.${entryKind}.amount`)}
                description={zeroAnswers ? t('entry.zeroHint') : undefined}
                currency={currency}
                value={amount}
                onChange={setAmount}
            />
            {takesUsed && (
                <AmountField
                    id="erp-cit-entry-used"
                    label={t(entryKind === 'LOSS' ? 'field.used' : 'expenseTax.less')}
                    description={t(entryKind === 'LOSS' ? 'entry.usedHint' : 'expenseTax.lessHint')}
                    currency={currency}
                    value={used}
                    onChange={setUsed}
                    problem={usedTooHigh ? t(entryKind === 'LOSS' ? 'entry.usedTooHigh' : 'expenseTax.lessTooHigh') : undefined}
                />
            )}
            {entryKind === 'ADVANCE' && <DayField id="erp-cit-entry-day" label={t('field.occurredOn')} value={occurredOn} onChange={setDay} from={`${year}-01-01`} to={today} />}
            <FormField label={t('field.proofRef')} description={t(`entries.${entryKind}.proof`)} error={refWrong ? t('entry.badRef') : undefined} required>
                <Input id="erp-cit-entry-proof" value={proofRef} maxLength={120} onChange={(e) => setRef(e.target.value)} />
            </FormField>
            <FormField label={t('field.explanation')} description={entryKind === 'ADJUSTMENT' ? t('entry.explanationHint') : undefined} required={entryKind === 'ADJUSTMENT'}>
                <Textarea id="erp-cit-entry-explanation" rows={3} maxLength={EXPLANATION_MAX} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
            </FormField>
            <FormField label={t('field.proofSha256')} description={t('entry.shaHint')} error={shaWrong ? t('entry.badSha') : undefined}>
                <Input id="erp-cit-entry-sha" value={proofSha256} maxLength={80} onChange={(e) => setSha(e.target.value)} autoComplete="off" spellCheck={false} />
            </FormField>
        </CitFormModal>
    );
}
