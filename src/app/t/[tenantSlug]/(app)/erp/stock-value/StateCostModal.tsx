'use client';

/**
 * Saying what goods cost, where no document tells the server (Inflect
 * Business P26): one or several of the rows that wait for the same reason,
 * each with the amount it cost in total. Another person approves it, and the
 * goods are valued the next time the stock is.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { ShadedRow } from '@/components/ui/shaded-row';
import { costingBase, quantityText, statedAccount, statedCauses, sumMinor, minorOf, typedAmount, valueMoney, type CostAdjustmentRow, type CostHoldRow } from '@/lib/erp/costing/value-ui';
import { ChoiceField, NumberField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import { EvidenceFields, useChangeEvidence } from './EvidenceFields';
import { useCostAccounts } from './use-value-lists';
import { useCommand, useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

export function StateCostModal({ bookId, today, first, rows, onClose, onDone }: {
    bookId: string;
    today: string;
    /** The row the dialog was opened from. */
    first: CostHoldRow;
    /** Every row on the page that waits for the same reason. */
    rows: readonly CostHoldRow[];
    onClose: () => void;
    onDone: (adjustmentNo: number) => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const causes = statedCauses(first.holdCode);
    const needs = statedAccount(first.holdCode);
    const [amounts, setAmounts] = useState<Readonly<Record<string, string>>>({ [first.id]: '' });
    const [account, setAccount] = useState('');
    const form = useChangeEvidence(today, causes);
    const accounts = useCostAccounts(bookId);
    const stock = useCostAccounts(bookId, 'INVENTORY');
    const command = useCommand('stated-cost');
    const { saving, error, send } = useValueSend(onClose);

    const lines = rows.filter((r) => r.id in amounts).map((r) => ({ targetId: r.id, amount: typedAmount(amounts[r.id], { zero: true }) }));
    const ready = form.ready !== null && lines.length > 0 && lines.every((l) => l.amount !== null) && (needs !== 'required' || account !== '');
    const total = sumMinor(lines.map((l) => (l.amount === null ? 0 : minorOf(l.amount))));

    async function save() {
        const done = await send<CostAdjustmentRow>(`${costingBase(bookId)}/adjustments`, command({ kind: 'STATED_COST', ...form.ready, ...(account && needs !== 'none' ? { otherAccount: account } : {}), lines }));
        if (done) onDone(done.adjustmentNo);
    }
    return (
        <ValueFormModal
            id="erp-stated-cost"
            title={t('erp.stockValue.state.title')}
            description={t(`erp.stockValue.state.${needs}`)}
            confirmLabel={t('erp.stockValue.sendForApproval')}
            disabled={!ready}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
            size="lg"
        >
            <ul className="space-y-tight">
                {rows.map((r) => (
                    <ShadedRow as="li" key={r.id} className="flex flex-wrap items-start justify-between gap-default text-sm">
                        <label className="flex min-w-0 flex-1 items-start gap-compact" htmlFor={`erp-stated-cost-row-${r.id}`}>
                            <Checkbox
                                id={`erp-stated-cost-row-${r.id}`}
                                size="sm"
                                checked={r.id in amounts}
                                onCheckedChange={(on) => setAmounts((all) => (on === true ? { ...all, [r.id]: '' } : Object.fromEntries(Object.entries(all).filter(([id]) => id !== r.id))))}
                            />
                            <span className="min-w-0 break-words">
                                <span className="block font-medium text-content-default">{r.itemLabel}</span>
                                <span className="block text-content-muted">{t('erp.stockValue.state.row', { quantity: quantityText(r.quantity, r.unitCode, locale), warehouse: r.warehouseCode })}</span>
                            </span>
                        </label>
                        {r.id in amounts && (
                            <div className="w-full sm:w-48">
                                <NumberField id={`erp-stated-cost-amount-${r.id}`} label={t('erp.stockValue.state.amount')} value={amounts[r.id]} onChange={(v) => setAmounts((all) => ({ ...all, [r.id]: v }))} />
                            </div>
                        )}
                    </ShadedRow>
                ))}
            </ul>
            <p className="text-sm text-content-muted" id="erp-stated-cost-total">{t('erp.stockValue.form.total', { amount: valueMoney(total, 'EUR', locale) })}</p>
            {needs !== 'none' && (
                <ChoiceField
                    id="erp-stated-cost-account"
                    label={t('erp.stockValue.form.account')}
                    description={t(`erp.stockValue.state.account.${needs}`)}
                    value={account}
                    onChange={setAccount}
                    required={needs === 'required'}
                    options={needs === 'required' ? [...stock.options, ...accounts.options] : accounts.options}
                    search
                    loading={accounts.loading || (needs === 'required' && stock.loading)}
                />
            )}
            <EvidenceFields id="erp-stated-cost" causes={causes} today={today} value={form.evidence} onChange={form.setEvidence} />
        </ValueFormModal>
    );
}
