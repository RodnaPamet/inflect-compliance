'use client';

/** Prepare ERP's takeover of a warehouse (Inflect Business P25.2c): the moment, and what was counted there, or that there is nothing. */
import { useMemo, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { blankStockLine, deviceClock, deviceInstant, stockLineBody, type StockFormLine } from '@/lib/erp/inventory-ui';
import { ActModal } from '../_shared/ActModal';
import { StockLineEditor } from '../_shared/StockLineEditor';
import type { BinRow, WarehouseRow } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function OpeningModal({ warehouse, bins, onClose, onDone, onStale }: {
    warehouse: Pick<WarehouseRow, 'id' | 'warehouseCode'>;
    bins: readonly BinRow[];
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('stock-opening', onStale);
    const [when, setWhen] = useState(() => deviceClock(new Date()));
    const [empty, setEmpty] = useState(false);
    const [lines, setLines] = useState<StockFormLine[]>([blankStockLine('line-1')]);
    const [outstandingRef, setOutstandingRef] = useState('');
    const holds = useMemo(() => !empty && lines.some((l) => l.externalReserved.trim() !== '' && l.externalReserved.trim() !== '0'), [empty, lines]);

    async function prepare() {
        const cutoverAt = deviceInstant(when.day, when.time);
        if (!cutoverAt) return act.setError(t('erp.inventory.need.moment'));
        const bodies: Record<string, string>[] = [];
        for (const [index, line] of empty ? [] : lines.entries()) {
            const read = stockLineBody(line, 'OPENING');
            if (!read.ok) return act.setError(t('erp.inventory.lineNeeds', { line: index + 1, need: t(`erp.inventory.need.${read.missing}`) }));
            bodies.push(read.body);
        }
        if (holds && !outstandingRef.trim()) return act.setError(t('erp.inventory.need.outstandingRef'));
        const answer = await act.send('/erp/inventory/activations', {
            commandId: act.commandId, warehouseId: warehouse.id, cutoverAt, lines: bodies, emptyOpening: empty,
            ...(holds ? { externalOutstandingRef: outstandingRef.trim() } : {}),
        });
        if (answer) onDone();
    }
    return (
        <ActModal
            id="erp-inventory-opening-form"
            title={t('erp.inventory.openingTitle', { warehouse: warehouse.warehouseCode })}
            description={t('erp.inventory.openingDesc')}
            confirm={t('erp.inventory.openingConfirm')}
            act={act}
            onConfirm={() => void prepare()}
            onClose={onClose}
        >
            <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                <FormField label={t('erp.inventory.cutoverDay')} description={t('erp.inventory.cutoverHint')} required>
                    <DatePicker id="erp-inventory-cutover-day" className="w-full" align="start" value={parseYMD(when.day)} onChange={(next) => setWhen((w) => ({ ...w, day: toYMD(next) ?? '' }))} />
                </FormField>
                <FormField label={t('erp.inventory.cutoverTime')} required>
                    <Input id="erp-inventory-cutover-time" type="time" value={when.time} onChange={(e) => setWhen((w) => ({ ...w, time: e.target.value }))} />
                </FormField>
            </div>
            <label className="flex items-start gap-compact text-sm" htmlFor="erp-inventory-opening-empty">
                <Checkbox id="erp-inventory-opening-empty" checked={empty} onCheckedChange={(v) => setEmpty(v === true)} />
                <span>{t('erp.inventory.openingEmptyChoice')}</span>
            </label>
            {!empty && <StockLineEditor id="erp-inventory-opening" form="OPENING" lines={lines} bins={bins} onChange={setLines} />}
            {holds && (
                <FormField label={t('erp.inventory.outstandingRef')} description={t('erp.inventory.outstandingRefHint')} required>
                    <Input id="erp-inventory-outstanding-ref" value={outstandingRef} onChange={(e) => setOutstandingRef(e.target.value)} maxLength={100} autoComplete="off" />
                </FormField>
            )}
        </ActModal>
    );
}
