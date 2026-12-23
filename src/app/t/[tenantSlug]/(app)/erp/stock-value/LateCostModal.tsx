'use client';

/**
 * A cost that came after the goods: freight, duty, insurance (Inflect Business
 * P26). The person picks the receipts it belongs to and the whole amount; the
 * server shares it between them by value or by quantity, and the part of goods
 * already sold goes to the cost of sales.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ShadedRow } from '@/components/ui/shaded-row';
import {
    costingBase,
    costReceiptsPath,
    quantityText,
    typedAmount,
    valueMoney,
    type CostAdjustmentRow,
    type CostedReceiptRow,
    type CostedReceiptsWire,
} from '@/lib/erp/costing/value-ui';
import { ERP_ADJUSTMENT_CAUSES, ERP_SHARE_BASES } from '@/lib/erp/costing/contract';
import { ChoiceField, NumberField, TextField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import { EvidenceFields, useChangeEvidence } from './EvidenceFields';
import { useCostAccounts } from './use-value-lists';
import { useValuePages, type PageShape } from './use-value-pages';
import { useCommand, useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

const PAGES: PageShape<CostedReceiptsWire, CostedReceiptRow> = { param: 'beforeNo', rows: (p) => p.items, next: (p) => p.nextBefore };
const CAUSES = ERP_ADJUSTMENT_CAUSES.LANDED_COST;

export interface ChangeFormProps {
    bookId: string;
    today: string;
    onClose: () => void;
    onDone: (adjustmentNo: number) => void;
}

export function LateCostModal({ bookId, today, onClose, onDone }: ChangeFormProps) {
    const t = useErpT();
    const locale = useLocale();
    const [q, setQ] = useState('');
    const [chosen, setChosen] = useState<readonly CostedReceiptRow[]>([]);
    const [amount, setAmount] = useState('');
    const [shareBasis, setShareBasis] = useState<string>('VALUE');
    const [account, setAccount] = useState('');
    const list = useValuePages(costReceiptsPath(bookId, q), PAGES);
    const accounts = useCostAccounts(bookId);
    const form = useChangeEvidence(today, CAUSES);
    const command = useCommand('late-cost');
    const { saving, error, send } = useValueSend(onClose);
    const whole = typedAmount(amount, { negative: true });
    const isChosen = (r: CostedReceiptRow) => chosen.some((c) => c.movementLineId === r.movementLineId);
    // What was chosen stays in sight while the search looks for more.
    const shown = [...chosen, ...list.rows.filter((r) => !isChosen(r))];

    async function save() {
        const body = command({ kind: 'LANDED_COST', ...form.ready, amount: whole, shareBasis, otherAccount: account, lines: chosen.map((r) => ({ targetId: r.movementLineId })) });
        const done = await send<CostAdjustmentRow>(`${costingBase(bookId)}/adjustments`, body);
        if (done) onDone(done.adjustmentNo);
    }
    return (
        <ValueFormModal
            id="erp-late-cost"
            title={t('erp.stockValue.kind.LANDED_COST')}
            description={t('erp.stockValue.lateCost.description')}
            confirmLabel={t('erp.stockValue.sendForApproval')}
            disabled={!form.ready || whole === null || account === '' || chosen.length === 0}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
            size="lg"
        >
            <TextField id="erp-late-cost-search" label={t('erp.stockValue.lateCost.receipts')} description={t('erp.stockValue.lateCost.receiptsHint')} value={q} onChange={setQ} required={false} maxLength={100} placeholder={t('erp.stockValue.searchPlaceholder')} />
            <ul className="space-y-tight" id="erp-late-cost-receipts">
                {shown.map((r) => (
                    <ShadedRow as="li" key={r.movementLineId} className="text-sm">
                        <label className="flex items-start gap-compact" htmlFor={`erp-late-cost-row-${r.movementLineId}`}>
                            <Checkbox
                                id={`erp-late-cost-row-${r.movementLineId}`}
                                size="sm"
                                checked={isChosen(r)}
                                onCheckedChange={(on) => setChosen((all) => (on === true ? [...all, r] : all.filter((c) => c.movementLineId !== r.movementLineId)))}
                            />
                            <span className="min-w-0 break-words">
                                <span className="block font-medium text-content-default">{r.itemLabel}</span>
                                <span className="block text-content-muted">
                                    {[r.purchaseOrder?.code, formatDate(r.occurredDay), r.warehouseCode, quantityText(r.quantity, r.unitCode, locale), valueMoney(r.valueMinor, 'EUR', locale)].filter(Boolean).join(' · ')}
                                </span>
                            </span>
                        </label>
                    </ShadedRow>
                ))}
            </ul>
            {list.failed && <p className="text-sm text-content-error" role="alert">{t('erp.stockValue.loadFailed')}</p>}
            {!list.loading && !list.failed && shown.length === 0 && <p className="text-sm text-content-muted">{t('erp.stockValue.lateCost.empty')}</p>}
            {list.hasMore && (
                <Button variant="secondary" size="sm" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-late-cost-more">{t('erp.stockValue.showMore')}</Button>
            )}
            <p className="text-sm text-content-muted" id="erp-late-cost-chosen">{t('erp.stockValue.lateCost.chosen', { count: chosen.length })}</p>
            <div className="grid gap-default md:grid-cols-2">
                <NumberField id="erp-late-cost-amount" label={t('erp.stockValue.lateCost.amount')} description={t('erp.stockValue.lateCost.amountHint')} value={amount} onChange={setAmount} />
                <ChoiceField
                    id="erp-late-cost-share"
                    label={t('erp.stockValue.lateCost.share')}
                    value={shareBasis}
                    onChange={setShareBasis}
                    options={ERP_SHARE_BASES.map((b) => ({ value: b, label: t(`erp.stockValue.share.${b}`) }))}
                />
            </div>
            <ChoiceField id="erp-late-cost-account" label={t('erp.stockValue.form.account')} description={t('erp.stockValue.lateCost.accountHint')} value={account} onChange={setAccount} options={accounts.options} search loading={accounts.loading} />
            <EvidenceFields id="erp-late-cost" causes={CAUSES} today={today} value={form.evidence} onChange={form.setEvidence} />
        </ValueFormModal>
    );
}
