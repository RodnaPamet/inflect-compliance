'use client';

/**
 * Lowering the value of goods worth less than they cost, or raising it back
 * (Inflect Business P26). A write-down takes at most the value, a write-up at
 * most what was written down before.
 */
import { useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { ERP_ADJUSTMENT_CAUSES } from '@/lib/erp/costing/contract';
import { costingBase, minorOf, stockValuesPath, typedAmount, valueMoney, type CostAdjustmentRow, type StockValueRow, type StockValuesWire } from '@/lib/erp/costing/value-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ChoiceField, NumberField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import { EvidenceFields, useChangeEvidence } from './EvidenceFields';
import type { ChangeFormProps } from './LateCostModal';
import { useCostAccounts } from './use-value-lists';
import { useCommand, useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

const nameOf = (r: StockValueRow) => `${r.sku} · ${r.itemLabel} · ${r.warehouseCode}`;

export function WriteChangeModal({ kind, bookId, today, onClose, onDone }: ChangeFormProps & { kind: 'WRITE_DOWN' | 'WRITE_UP' }) {
    const t = useErpT();
    const locale = useLocale();
    const causes = ERP_ADJUSTMENT_CAUSES[kind];
    const [q, setQ] = useState('');
    const [pool, setPool] = useState<StockValueRow | null>(null);
    const [amount, setAmount] = useState('');
    const [account, setAccount] = useState('');
    const read = useTenantSWR<StockValuesWire>(stockValuesPath(bookId, { search: q }));
    const mostOf = (r: StockValueRow) => String(kind === 'WRITE_DOWN' ? r.valueMinor : r.writtenDownMinor);
    const found = useMemo(() => (read.data?.items ?? []).filter((r) => String(kind === 'WRITE_DOWN' ? r.valueMinor : r.writtenDownMinor) !== '0'), [read.data, kind]);
    const accounts = useCostAccounts(bookId);
    const form = useChangeEvidence(today, causes);
    const command = useCommand(kind === 'WRITE_DOWN' ? 'write-down' : 'write-up');
    const { saving, error, send } = useValueSend(onClose);
    const given = typedAmount(amount);
    const tooMuch = pool !== null && given !== null && BigInt(minorOf(given)) > BigInt(mostOf(pool));

    async function save() {
        if (!pool) return;
        const body = command({ kind, ...form.ready, ...(account ? { otherAccount: account } : {}), lines: [{ targetId: pool.id, amount: given }] });
        const done = await send<CostAdjustmentRow>(`${costingBase(bookId)}/adjustments`, body);
        if (done) onDone(done.adjustmentNo);
    }
    return (
        <ValueFormModal
            id="erp-write-change"
            title={t(`erp.stockValue.kind.${kind}`)}
            description={t(`erp.stockValue.kindHint.${kind}`)}
            confirmLabel={t('erp.stockValue.sendForApproval')}
            disabled={!form.ready || pool === null || given === null || tooMuch}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
            size="lg"
        >
            <FormField label={t('erp.stockValue.write.goods')} description={kind === 'WRITE_UP' ? t('erp.stockValue.write.onlyDown') : undefined} required>
                <Combobox
                    id="erp-write-change-goods"
                    options={found.map((r) => ({ value: r.id, label: nameOf(r) }))}
                    selected={pool ? { value: pool.id, label: nameOf(pool) } : null}
                    setSelected={(o) => { if (o) setPool(found.find((r) => r.id === o.value) ?? pool); }}
                    onSearchChange={setQ}
                    shouldFilter={false}
                    loading={read.isLoading}
                    matchTriggerWidth
                    placeholder={t('erp.stockValue.write.pick')}
                    searchPlaceholder={t('erp.stockValue.searchPlaceholder')}
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            <NumberField
                id="erp-write-change-amount"
                label={t(`erp.stockValue.write.amount.${kind}`)}
                description={pool ? t(tooMuch ? 'erp.stockValue.write.tooMuch' : 'erp.stockValue.write.atMost', { amount: valueMoney(mostOf(pool), 'EUR', locale) }) : undefined}
                value={amount}
                onChange={setAmount}
            />
            <ChoiceField id="erp-write-change-account" label={t('erp.stockValue.form.account')} description={t('erp.stockValue.write.accountHint')} value={account} onChange={setAccount} required={false} options={accounts.options} search loading={accounts.loading} />
            <EvidenceFields id="erp-write-change" causes={causes} today={today} value={form.evidence} onChange={form.setEvidence} />
        </ValueFormModal>
    );
}
