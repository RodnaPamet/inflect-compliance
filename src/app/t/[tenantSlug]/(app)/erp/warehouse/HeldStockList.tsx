'use client';

/**
 * What a sales order holds and from which bin (Inflect Business P25.2c):
 * where a picker walks first. Each can be put on the list whole, or let go
 * so another lot can be picked instead.
 */
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import type { HeldStock } from '@/lib/erp/warehouse-work-ui';
import type { ItemRow } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

function HeldRow({ orderId, held, item, locked, onAdd, onReleased }: {
    orderId: string;
    held: HeldStock;
    item: ItemRow | undefined;
    locked: boolean;
    onAdd: () => void;
    onReleased: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('erp-let-go', onReleased);
    const sku = item?.sku ?? '…';
    async function letGo() {
        const done = await act.send(`/erp/sales-orders/${orderId}/releases`, { commandId: act.commandId, reservations: [{ reservationId: held.id }] });
        if (done) onReleased();
    }
    return (
        <ShadedRow as="li" padding="none" className="space-y-compact p-default" data-testid="erp-held-stock">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <p className="min-w-0 flex-1 basis-40 break-words text-sm text-content-default">
                    <span className="block text-base font-mono text-content-emphasis">{held.binCode}</span>
                    <span className="block">{t('erp.warehouseWork.heldItem', { item: sku, quantity: held.open, unit: item?.unit.unitCode ?? '' })}</span>
                    {held.lotCode && <span className="block">{t('erp.inventory.lotNamed', { lot: held.lotCode })}</span>}
                    {held.serialCode && <span className="block">{t('erp.inventory.serialNamed', { serial: held.serialCode })}</span>}
                </p>
                <div className="flex flex-wrap gap-compact">
                    <Button variant="ghost" size="sm" disabled={locked || act.saving} onClick={() => void letGo()} aria-label={t('erp.warehouseWork.letGoNamed', { item: sku, bin: held.binCode })}>
                        {t('erp.warehouseWork.letGo')}
                    </Button>
                    <Button variant="secondary" size="sm" disabled={locked || act.saving} onClick={onAdd} aria-label={t('erp.warehouseWork.pickNamed', { item: sku, bin: held.binCode })}>
                        {t('erp.warehouseWork.pick')}
                    </Button>
                </div>
            </div>
            {act.error && <p className="text-sm text-content-error" role="alert">{act.error}</p>}
        </ShadedRow>
    );
}

export function HeldStockList({ orderId, held, names, locked, onAdd, onReleased }: {
    orderId: string;
    held: readonly HeldStock[];
    names: ReadonlyMap<string, ItemRow>;
    locked: boolean;
    onAdd: (held: HeldStock) => void;
    onReleased: () => void;
}) {
    const t = useErpT();
    if (held.length === 0) return null;
    return (
        <section className="space-y-default" aria-labelledby="erp-pick-held-title" id="erp-pick-held">
            <div className="space-y-tight">
                <Heading level={2} id="erp-pick-held-title">{t('erp.warehouseWork.heldTitle')}</Heading>
                <p className="text-sm text-content-muted">{t('erp.warehouseWork.heldHint')}</p>
            </div>
            <ul className="space-y-compact">
                {[...held].sort((a, b) => a.binCode.localeCompare(b.binCode)).map((h) => (
                    <HeldRow key={h.id} orderId={orderId} held={h} item={names.get(h.itemId)} locked={locked} onAdd={() => onAdd(h)} onReleased={onReleased} />
                ))}
            </ul>
        </section>
    );
}
