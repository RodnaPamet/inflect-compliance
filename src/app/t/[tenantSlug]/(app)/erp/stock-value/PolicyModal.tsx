'use client';

/**
 * Preparing how goods are valued (Inflect Business P26): for which goods, from
 * which day, by which method and on which accounts. Another person approves
 * it. Choosing goods that have a policy starts from that one.
 */
import { useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { costingBase, ERP_COST_METHODS, POLICY_ACCOUNTS, receivedIsShared, type CostingSetupWire, type CostPolicyRow, type PolicyAccount } from '@/lib/erp/costing/value-ui';
import { ChoiceField, DayField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import { useCostAccounts } from './use-value-lists';
import { useCommand, useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

/** The picker cannot hold an empty value; this one is the policy of every item without a class. */
const GENERAL = 'general';

const accountsOf = (p: CostPolicyRow | undefined) => Object.fromEntries(POLICY_ACCOUNTS.map((k) => [k, p?.[k] ?? ''])) as Record<PolicyAccount, string>;

export function PolicyModal({ bookId, today, setup, onClose, onDone }: { bookId: string; today: string; setup: CostingSetupWire; onClose: () => void; onDone: (revision: number) => void }) {
    const t = useErpT();
    // The newest of these goods that was not turned down.
    const latestOf = (goods: string) => setup.policies.find((p) => (p.costClassId ?? GENERAL) === goods && p.policyStatus !== 'REJECTED');
    const [goods, setGoods] = useState(GENERAL);
    const [costMethod, setMethod] = useState<string>(latestOf(GENERAL)?.costMethod ?? '');
    const [accounts, setAccounts] = useState(() => accountsOf(latestOf(GENERAL)));
    // The first policy has to hold on the day the first warehouse was counted in.
    const [effectiveFrom, setDay] = useState(() => (setup.policies.length === 0 ? (setup.warehouses.map((w) => w.openingDay).sort()[0] ?? today) : today));
    const free = useCostAccounts(bookId);
    const stock = useCostAccounts(bookId, 'INVENTORY');
    const command = useCommand('cost-policy');
    const { saving, error, send } = useValueSend(onClose);
    const shared = receivedIsShared(accounts);
    const choose = (next: string) => {
        setGoods(next);
        const from = latestOf(next);
        if (from) {
            setMethod(from.costMethod);
            setAccounts(accountsOf(from));
        }
    };

    async function save() {
        const body = command({ costClassId: goods === GENERAL ? null : goods, effectiveFrom, costMethod, ...accounts });
        const done = await send<CostPolicyRow>(`${costingBase(bookId)}/policies`, body);
        if (done) onDone(done.revision);
    }
    return (
        <ValueFormModal
            id="erp-cost-policy"
            title={t('erp.stockValue.setup.policy.title')}
            description={t('erp.stockValue.setup.policy.description')}
            confirmLabel={t('erp.stockValue.sendForApproval')}
            disabled={effectiveFrom === '' || costMethod === '' || POLICY_ACCOUNTS.some((k) => accounts[k] === '') || shared}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
            size="lg"
        >
            <div className="grid gap-default md:grid-cols-2">
                <ChoiceField
                    id="erp-cost-policy-goods"
                    label={t('erp.stockValue.setup.policy.goods')}
                    value={goods}
                    onChange={choose}
                    options={[{ value: GENERAL, label: t('erp.stockValue.setup.policy.general') }, ...setup.classes.filter((c) => c.active).map((c) => ({ value: c.id, label: `${c.code} · ${c.label}` }))]}
                />
                <DayField id="erp-cost-policy-day" label={t('erp.stockValue.setup.policy.from')} description={t('erp.stockValue.setup.policy.fromHint')} value={effectiveFrom} onChange={setDay} before="2026-01-01" />
            </div>
            <ChoiceField
                id="erp-cost-policy-method"
                label={t('erp.stockValue.col.method')}
                description={costMethod ? t(`erp.stockValue.methodHint.${costMethod}`) : undefined}
                value={costMethod}
                onChange={setMethod}
                options={ERP_COST_METHODS.map((m) => ({ value: m, label: t(`erp.stockValue.method.${m}`) }))}
            />
            <div className="grid gap-default md:grid-cols-2">
                {POLICY_ACCOUNTS.map((k) => {
                    const from = k === 'inventoryAccount' ? stock : free;
                    return (
                        <ChoiceField
                            key={k}
                            id={`erp-cost-policy-${k}`}
                            label={t(`erp.stockValue.account.${k}`)}
                            description={t(`erp.stockValue.accountHint.${k}`)}
                            value={accounts[k]}
                            onChange={(v) => setAccounts((all) => ({ ...all, [k]: v }))}
                            options={from.options}
                            search
                            loading={from.loading}
                        />
                    );
                })}
            </div>
            {shared && <InlineNotice variant="warning" id="erp-cost-policy-shared">{t('erp.stockValue.setup.policy.shared')}</InlineNotice>}
        </ValueFormModal>
    );
}
