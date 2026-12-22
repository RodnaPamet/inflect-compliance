'use client';

/**
 * Who confirms a sales order in this workspace (Inflect Business P25.3e):
 * whoever writes it, or a second person who approves. It is kept with the
 * purchasing policy, so the change names that policy's version and leaves its
 * tolerances as they are. An order already confirmed keeps the rule it was
 * confirmed under.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ErpPurchasingPolicyView } from '@/app-layer/usecases/erp/supplier-terms';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { Wire } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../_shared/ActModal';
import { useOrderAct } from './use-order-act';

const POLICY_PATH = '/erp/purchasing/policy';

export function ConfirmRuleModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { data: policy, error: unread, mutate } = useTenantSWR<Wire<ErpPurchasingPolicyView>>(POLICY_PATH);
    // Null shows the rule in force; a change made meanwhile drops the choice, so the person decides on what is there now.
    const [choice, setChoice] = useState<boolean | null>(null);
    const act = useOrderAct(
        {
            onClose,
            onDone: () => {
                void mutate();
                onDone();
            },
            onChangedMeanwhile: () => {
                setChoice(null);
                void mutate();
            },
        },
        'erp-sales-confirm-rule',
    );
    const second = choice ?? policy?.salesOrderSecondPerson ?? false;

    function submit() {
        if (!policy) return;
        if (second === policy.salesOrderSecondPerson) {
            onClose();
            return;
        }
        const { quantityToleranceBp, priceToleranceBp, amountToleranceMinor, version } = policy;
        void act.send(POLICY_PATH, { expectedVersion: version, quantityToleranceBp, priceToleranceBp, amountToleranceMinor, salesOrderSecondPerson: second }, 'PUT');
    }

    return (
        <ActModal
            id="erp-sales-confirm-rule-dialog"
            title={t('erp.salesOrders.confirmRule.title')}
            description={t('erp.salesOrders.confirmRule.description')}
            confirm={t('erp.salesOrders.confirmRule.submit')}
            act={{ saving: act.saving, error: act.error ?? (unread && !policy ? t('erp.salesOrders.loadFailed') : null) }}
            disabled={!policy}
            onClose={onClose}
            onConfirm={submit}
        >
            <div className="space-y-tight">
                <div className="flex items-center gap-compact">
                    <Switch
                        id="erp-sales-confirm-rule-second"
                        checked={second}
                        disabled={!policy || act.saving}
                        onCheckedChange={setChoice}
                        aria-describedby="erp-sales-confirm-rule-help"
                    />
                    <Label htmlFor="erp-sales-confirm-rule-second">{t('erp.salesOrders.confirmRule.second')}</Label>
                </div>
                <p id="erp-sales-confirm-rule-help" className="text-xs text-content-muted">
                    {t(second ? 'erp.salesOrders.confirmRule.secondHelp' : 'erp.salesOrders.confirmRule.authorHelp')}
                </p>
            </div>
        </ActModal>
    );
}
