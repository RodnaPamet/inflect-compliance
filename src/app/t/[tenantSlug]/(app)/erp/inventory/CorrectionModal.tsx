'use client';

/** Prepare a correction (Inflect Business P25.2c): the warehouse, why, and what goes in or out. Nothing moves until somebody else approves it. */
import { useMemo, useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { blankStockLine, ERP_CORRECTION_REASON_CHOICES, stockLineBody, type StockFormLine } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import { StockLineEditor } from '../_shared/StockLineEditor';
import type { WarehouseChoice, WarehouseDetail } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function CorrectionModal({ warehouses, onClose, onDone }: {
    warehouses: readonly WarehouseChoice[];
    onClose: () => void;
    onDone: (correctionId: string) => void;
}) {
    const t = useErpT();
    // ERP corrects only the stock it keeps; a correction is also the one way to change a frozen warehouse.
    const options = useMemo(
        () => warehouses.filter((w) => w.writer === 'ERP' && w.status !== 'ARCHIVED').map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` })),
        [warehouses],
    );
    const act = useErpAct('stock-correction');
    const [warehouseId, setWarehouseId] = useState(options.length === 1 ? options[0].value : '');
    const [reasonCode, setReasonCode] = useState('');
    const [supportRef, setSupportRef] = useState('');
    const [lines, setLines] = useState<StockFormLine[]>([blankStockLine('line-1')]);
    const warehouse = useTenantSWR<WarehouseDetail>(warehouseId ? `/erp/inventory/warehouses/${warehouseId}` : null, { keepPreviousData: false });

    async function prepare() {
        if (!warehouseId) return act.setError(t('erp.inventory.need.warehouse'));
        if (!reasonCode) return act.setError(t('erp.inventory.need.reason'));
        const bodies: Record<string, string>[] = [];
        for (const [index, line] of lines.entries()) {
            const read = stockLineBody(line, 'CORRECTION');
            if (!read.ok) return act.setError(t('erp.inventory.lineNeeds', { line: index + 1, need: t(`erp.inventory.need.${read.missing}`) }));
            bodies.push(read.body);
        }
        const answer = await act.send<{ correction: { id: string } }>('/erp/inventory/corrections', {
            commandId: act.commandId, warehouseId, reasonCode, lines: bodies, ...(supportRef.trim() ? { supportRef: supportRef.trim() } : {}),
        });
        if (answer) onDone(answer.correction.id);
    }
    return (
        <ActModal
            id="erp-inventory-correction-form"
            title={t('erp.inventory.correctionTitle')}
            description={t('erp.inventory.correctionDesc')}
            confirm={t('erp.inventory.correctionConfirm')}
            act={act}
            onConfirm={() => void prepare()}
            onClose={onClose}
        >
            <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                <SelectField
                    id="erp-inventory-correction-warehouse"
                    label={t('erp.inventory.warehouse')}
                    options={options}
                    value={warehouseId}
                    onChange={(id) => {
                        setWarehouseId(id);
                        // A bin belongs to the warehouse it was picked in.
                        setLines((prev) => prev.map((l) => ({ ...l, binId: '' })));
                    }}
                    required
                    search
                />
                <SelectField
                    id="erp-inventory-correction-reason"
                    label={t('erp.inventory.reason')}
                    options={ERP_CORRECTION_REASON_CHOICES.map((r) => ({ value: r, label: t(`erp.inventory.correctionReason.${r}`) }))}
                    value={reasonCode}
                    onChange={setReasonCode}
                    required
                />
            </div>
            <StockLineEditor id="erp-inventory-correction" form="CORRECTION" lines={lines} bins={warehouse.data?.bins ?? []} onChange={setLines} />
            <FormField label={t('erp.inventory.supportRef')} description={t('erp.inventory.supportRefHint')}>
                <Input id="erp-inventory-correction-ref" value={supportRef} onChange={(e) => setSupportRef(e.target.value)} maxLength={100} autoComplete="off" />
            </FormField>
        </ActModal>
    );
}
