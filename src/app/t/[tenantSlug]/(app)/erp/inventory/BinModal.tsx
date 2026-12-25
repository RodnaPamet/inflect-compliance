'use client';

/** Add a bin to a warehouse (Inflect Business P25.2c): for storing, or for goods held back, which are never available. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ERP_BIN_USES } from '@/lib/erp/inventory-ui';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function BinModal({ warehouseId, onClose, onDone }: { warehouseId: string; onClose: () => void; onDone: () => void }) {
    const t = useErpT();
    const act = useErpAct('erp-bin');
    const [code, setCode] = useState('');
    const [use, setUse] = useState<string>('STORAGE');
    async function save() {
        if (!code.trim()) return act.setError(t('erp.inventory.need.binCode'));
        if (await act.send(`/erp/inventory/warehouses/${warehouseId}/bins`, { binCode: code.trim(), binUse: use })) onDone();
    }
    return (
        <ActModal id="erp-inventory-bin-form" title={t('erp.inventory.binTitle')} description={t('erp.inventory.binDesc')} confirm={t('erp.inventory.binConfirm')} act={act} onConfirm={() => void save()} onClose={onClose}>
            <FormField label={t('erp.inventory.binCode')} description={t('erp.inventory.codeHint')} required>
                <Input id="erp-inventory-bin-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={30} autoComplete="off" />
            </FormField>
            <SelectField
                id="erp-inventory-bin-use"
                label={t('erp.inventory.binUseLabel')}
                options={ERP_BIN_USES.map((u) => ({ value: u, label: t(`erp.inventory.binUse.${u}`) }))}
                value={use}
                onChange={(v) => setUse(v || 'STORAGE')}
                required
            />
        </ActModal>
    );
}
