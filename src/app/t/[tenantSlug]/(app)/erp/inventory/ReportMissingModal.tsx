'use client';

/** Report units of a transfer that did not arrive (Inflect Business P25.2c); a task to look for them goes to whoever is named. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { UserCombobox } from '@/components/ui/user-combobox';
import { typedQuantity } from '@/lib/erp/inventory-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { ActModal } from '../_shared/ActModal';
import type { TransferDetail } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function ReportMissingModal({ transferId, line, onClose, onDone, onStale }: {
    transferId: string;
    line: TransferDetail['lines'][number];
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const act = useErpAct('stock-missing', onStale);
    const [quantity, setQuantity] = useState(line.receivable);
    const [assignee, setAssignee] = useState<string | null>(null);
    const typed = line.serialCode ? '1' : typedQuantity(quantity);
    async function report() {
        if (!typed) return act.setError(t('erp.inventory.need.quantity'));
        const answer = await act.send('/erp/inventory/exceptions', {
            commandId: act.commandId, transferId, transferLineId: line.id, ...(line.serialCode ? {} : { quantity: typed }), ...(assignee ? { assigneeUserId: assignee } : {}),
        });
        if (answer) onDone();
    }
    return (
        <ActModal
            id="erp-inventory-missing"
            title={t('erp.inventory.missingTitle', { item: line.itemSku })}
            description={t('erp.inventory.missingDesc')}
            confirm={t('erp.inventory.missingConfirm')}
            act={act}
            onConfirm={() => void report()}
            onClose={onClose}
        >
            {!line.serialCode && (
                <FormField label={t('erp.inventory.quantityIn', { unit: line.unitCode })} required>
                    <Input id="erp-inventory-missing-quantity" inputMode="decimal" autoComplete="off" value={quantity} onChange={(e) => setQuantity(e.target.value)} maxLength={24} />
                </FormField>
            )}
            <FormField label={t('erp.inventory.missingAssignee')} description={t('erp.inventory.missingAssigneeHint')}>
                <UserCombobox id="erp-inventory-missing-assignee" tenantSlug={tenantSlug} seatsOf="ERP" selectedId={assignee} onChange={setAssignee} />
            </FormField>
        </ActModal>
    );
}
