'use client';

/**
 * Goods received that no bill will ever come for (Inflect Business P26): the
 * person takes order lines off the account that waits for their bills, each
 * by at most what stands open.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ShadedRow } from '@/components/ui/shaded-row';
import { ERP_ADJUSTMENT_CAUSES } from '@/lib/erp/costing/contract';
import { costingBase, minorOf, notBilledPath, settlesAtMost, sumMinor, typedAmount, valueMoney, type CostAdjustmentRow, type NotBilledRow, type NotBilledWire } from '@/lib/erp/costing/value-ui';
import { minorAsText } from '@/lib/erp/ledger';
import { ChoiceField, NumberField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import { EvidenceFields, useChangeEvidence } from './EvidenceFields';
import type { ChangeFormProps } from './LateCostModal';
import { useCostAccounts } from './use-value-lists';
import { useValuePages, type PageShape } from './use-value-pages';
import { useCommand, useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

const PAGES: PageShape<NotBilledWire, NotBilledRow> = { param: 'cursor', rows: (p) => p.lines, next: (p) => p.nextCursor };
const CAUSES = ERP_ADJUSTMENT_CAUSES.SETTLEMENT;

export function SettlementModal({ bookId, today, onClose, onDone }: ChangeFormProps) {
    const t = useErpT();
    const locale = useLocale();
    const [amounts, setAmounts] = useState<Readonly<Record<string, string>>>({});
    const [account, setAccount] = useState('');
    const list = useValuePages(notBilledPath(bookId), PAGES);
    const accounts = useCostAccounts(bookId);
    const form = useChangeEvidence(today, CAUSES);
    const command = useCommand('settlement');
    const { saving, error, send } = useValueSend(onClose);
    const currency = list.first?.currency ?? 'EUR';
    const rows = list.rows.filter((r) => r.openMinor !== '0');
    const lines = rows
        .filter((r) => r.purchaseOrderLineId in amounts)
        .map((r) => ({ row: r, amount: typedAmount(amounts[r.purchaseOrderLineId], { negative: true }) }))
        .map(({ row, amount }) => ({ targetId: row.purchaseOrderLineId, amount: amount !== null && settlesAtMost(amount, row.openMinor) ? amount : null }));
    const total = sumMinor(lines.map((l) => (l.amount === null ? 0 : minorOf(l.amount))));

    async function save() {
        const done = await send<CostAdjustmentRow>(`${costingBase(bookId)}/adjustments`, command({ kind: 'SETTLEMENT', ...form.ready, otherAccount: account, lines }));
        if (done) onDone(done.adjustmentNo);
    }
    return (
        <ValueFormModal
            id="erp-settlement"
            title={t('erp.stockValue.kind.SETTLEMENT')}
            description={t('erp.stockValue.settlement.description')}
            confirmLabel={t('erp.stockValue.sendForApproval')}
            disabled={!form.ready || account === '' || lines.length === 0 || lines.some((l) => l.amount === null)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
            size="lg"
        >
            <ul className="space-y-tight" id="erp-settlement-lines">
                {rows.map((r) => {
                    const id = r.purchaseOrderLineId;
                    return (
                        <ShadedRow as="li" key={id} className="flex flex-wrap items-start justify-between gap-default text-sm">
                            <label className="flex min-w-0 flex-1 items-start gap-compact" htmlFor={`erp-settlement-row-${id}`}>
                                <Checkbox
                                    id={`erp-settlement-row-${id}`}
                                    size="sm"
                                    checked={id in amounts}
                                    onCheckedChange={(on) => setAmounts((all) => (on === true ? { ...all, [id]: minorAsText(BigInt(r.openMinor)) } : Object.fromEntries(Object.entries(all).filter(([k]) => k !== id))))}
                                />
                                <span className="min-w-0 break-words">
                                    <span className="block font-medium text-content-default">{r.sku}</span>
                                    <span className="block text-content-muted">
                                        {[r.purchaseOrder, r.openSince ? t('erp.stockValue.settlement.since', { day: formatDate(r.openSince) }) : null].filter(Boolean).join(' · ')}
                                    </span>
                                    <span className="block tabular-nums text-content-muted">{t('erp.stockValue.settlement.open', { amount: valueMoney(r.openMinor, currency, locale) })}</span>
                                </span>
                            </label>
                            {id in amounts && (
                                <div className="w-full sm:w-48">
                                    <NumberField id={`erp-settlement-amount-${id}`} label={t('erp.stockValue.settlement.amount')} value={amounts[id]} onChange={(v) => setAmounts((all) => ({ ...all, [id]: v }))} />
                                </div>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
            {list.failed && <p className="text-sm text-content-error" role="alert">{t('erp.stockValue.loadFailed')}</p>}
            {!list.loading && !list.failed && rows.length === 0 && <p className="text-sm text-content-muted">{t('erp.stockValue.settlement.empty')}</p>}
            {list.hasMore && (
                <Button variant="secondary" size="sm" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-settlement-more">{t('erp.stockValue.showMore')}</Button>
            )}
            {lines.some((l) => l.amount === null) && <p className="text-sm text-content-muted" id="erp-settlement-limit">{t('erp.stockValue.settlement.limit')}</p>}
            <p className="text-sm text-content-muted" id="erp-settlement-total">{t('erp.stockValue.form.total', { amount: valueMoney(total, currency, locale) })}</p>
            <ChoiceField id="erp-settlement-account" label={t('erp.stockValue.form.account')} description={t('erp.stockValue.settlement.accountHint')} value={account} onChange={setAccount} options={accounts.options} search loading={accounts.loading} />
            <EvidenceFields id="erp-settlement" causes={CAUSES} today={today} value={form.evidence} onChange={form.setEvidence} />
        </ValueFormModal>
    );
}
