'use client';

/**
 * Entering the year before from its filed statements (Inflect Business
 * P18.3): one amount per line, in the currency and rounding they were filed
 * in. The totals are added up while the person types, so a figure copied
 * wrong shows before it is sent; the server checks the same three rules.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import {
    filedLines,
    filedTotals,
    isStatementAmount,
    isStatementRef,
    statementExact,
    statementLabel,
    statementsRoot,
    type CatalogueWire,
} from '@/lib/erp/statements/statements-ui';
import { STATEMENT_KINDS } from './ComparativeFigures';
import { ChoiceField, ReferenceField } from './fields';
import { StatementFormModal } from './StatementFormModal';
import type { StatementScope } from './StatementsClient';
import { useStatementSend } from './use-statement-send';

export function ComparativeModal({
    scope,
    year,
    catalogue,
    failed,
    onClose,
    onDone,
    onStale,
}: {
    scope: StatementScope;
    /** The filed year, the one before the statements' year. */
    year: string;
    catalogue: CatalogueWire | null;
    failed: boolean;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const [commandId] = useState(() => newErpCommandId('comparative'));
    const [statedIn, setStatedIn] = useState<string>('THOUSANDS');
    const [evidenceReference, setEvidence] = useState('');
    const [amounts, setAmounts] = useState<Record<string, string>>({});
    const lineLabel = useCallback(
        (code: string) => {
            const line = catalogue?.lines.find((l) => l.code === code);
            return line ? statementLabel(line.label, locale) : null;
        },
        [catalogue, locale],
    );
    const { saving, error, send } = useStatementSend({ onStale, lineLabel });

    const currency = Number(year) < 2026 ? 'BGN' : 'EUR';
    const totals = useMemo(() => filedTotals(catalogue?.lines ?? [], amounts), [catalogue, amounts]);
    const lines = filedLines(amounts);
    const wrong = lines.some((l) => !isStatementAmount(l.amount));
    const pairs = [
        { id: 'balance', left: totals.assets, right: totals.funding },
        { id: 'result', left: totals.result, right: totals.resultInEquity },
        ...(totals.cashFlowGiven ? [{ id: 'cash' as const, left: totals.cash, right: totals.cashInBalance }] : []),
    ] as const;
    const agrees = pairs.every((p) => p.left === p.right);

    const confirm = async () => {
        const answer = await send(`${statementsRoot(scope.bookId)}/comparatives`, {
            commandId,
            fiscalYear: Number(year),
            currency,
            statedIn,
            evidenceReference: evidenceReference.trim(),
            lines,
        });
        if (answer) onDone(t('prior.proposed'));
    };
    return (
        <StatementFormModal
            id="erp-statements-prior-form"
            title={t('prior.formTitle', { year })}
            description={t('prior.formDesc', { currency })}
            confirmLabel={t('prior.propose')}
            disabled={!catalogue || lines.length === 0 || wrong || !agrees || !isStatementRef(evidenceReference)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            <ChoiceField
                id="erp-statements-prior-stated"
                label={t('prior.statedIn')}
                description={statedIn === 'THOUSANDS' ? t('prior.thousandsDesc') : t('prior.exactDesc')}
                options={[
                    { value: 'THOUSANDS', label: t('statedIn.THOUSANDS') },
                    { value: 'EXACT', label: t('statedIn.EXACT') },
                ]}
                value={statedIn}
                onChange={setStatedIn}
            />
            <ReferenceField id="erp-statements-prior-evidence" label={t('paper.ref')} description={t('prior.evidenceDesc')} value={evidenceReference} onChange={setEvidence} />
            <InlineNotice variant={agrees ? 'info' : 'warning'} id="erp-statements-prior-totals">
                <ul className="space-y-tight">
                    {pairs.map((p) => (
                        <li key={p.id}>{t(`prior.total.${p.id}`, { left: statementExact(p.left, locale), right: statementExact(p.right, locale) })}</li>
                    ))}
                </ul>
                {!agrees && <p>{t('prior.mustAgree')}</p>}
            </InlineNotice>
            {failed && <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>}
            {catalogue &&
                STATEMENT_KINDS.map((kind) => (
                    <section key={kind} className="space-y-compact">
                        <Heading level={3}>{t(`component.${kind}`)}</Heading>
                        {kind === 'CASH_FLOW' && <p className="text-sm text-content-muted">{t('prior.cashOptional')}</p>}
                        <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                            {catalogue.lines
                                .filter((l) => l.statement === kind && l.kind === 'LEAF')
                                .map((l) => {
                                    const value = amounts[l.code] ?? '';
                                    return (
                                        <FormField key={l.code} label={statementLabel(l.label, locale)} error={value.trim() !== '' && !isStatementAmount(value) ? t('prior.badAmount') : undefined}>
                                            <Input
                                                id={`erp-statements-prior-line-${l.code}`}
                                                inputMode="decimal"
                                                className="text-right tabular-nums"
                                                value={value}
                                                onChange={(e) => setAmounts((a) => ({ ...a, [l.code]: e.target.value }))}
                                            />
                                        </FormField>
                                    );
                                })}
                        </div>
                    </section>
                ))}
        </StatementFormModal>
    );
}
