'use client';

/** How an item is tracked (Inflect Business P25.2c): by quantity, by lot (with or without an expiry day) or by serial number. Fixed once it has moved. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Switch } from '@/components/ui/switch';
import { ERP_ITEM_TRACKINGS } from '@/lib/erp/inventory-ui';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import type { ItemRow } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function ItemRuleModal({ item, onClose, onDone, onStale }: { item: ItemRow; onClose: () => void; onDone: () => void; onStale: () => void }) {
    const t = useErpT();
    const act = useErpAct('erp-item-rule', onStale);
    const [tracking, setTracking] = useState<string>(item.stockRule.tracking);
    const [expiry, setExpiry] = useState(item.stockRule.expiryTracked);
    async function save() {
        const body = { expectedVersion: item.stockRule.version, tracking, expiryTracked: tracking === 'LOT' && expiry };
        if (await act.send(`/erp/inventory/items/${item.id}/stock-rule`, body, 'PUT')) onDone();
    }
    return (
        <ActModal id="erp-inventory-rule-form" title={t('erp.inventory.ruleTitle', { item: item.sku })} description={t('erp.inventory.ruleDesc')} confirm={t('erp.inventory.ruleConfirm')} act={act} onConfirm={() => void save()} onClose={onClose}>
            <SelectField
                id="erp-inventory-rule-tracking"
                label={t('erp.inventory.tracking')}
                options={ERP_ITEM_TRACKINGS.map((k) => ({ value: k, label: t(`erp.inventory.trackingKind.${k}`) }))}
                value={tracking}
                onChange={(v) => setTracking(v || 'NONE')}
                required
            />
            {tracking === 'LOT' && (
                <FormField label={t('erp.inventory.expirySwitch')} description={t('erp.inventory.expirySwitchHint')} orientation="horizontal">
                    <Switch id="erp-inventory-rule-expiry" checked={expiry} onCheckedChange={setExpiry} />
                </FormField>
            )}
        </ActModal>
    );
}
