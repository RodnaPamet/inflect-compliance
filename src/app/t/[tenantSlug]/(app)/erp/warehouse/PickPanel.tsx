'use client';

/**
 * Picking a sales order and sending it out (Inflect Business P25.2c). An
 * order sends only what it holds, so what was picked and is not held yet is
 * held first, and the goods leave only when all of it is. When there is
 * less than was picked, nothing leaves: what could be held stays held, the
 * list stays as typed, and the page says so.
 */
import { useMemo, useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { quantityOf } from '@/lib/erp/quantity';
import { ERP_SALES_ORDER_OPEN, type ErpSalesOrderStatusCode } from '@/lib/erp/sales-orders';
import { planPick, type WorkEntry, type WorkLine } from '@/lib/erp/warehouse-work-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useErpT, useItemNames } from '../_shared/use-erp-ui';
import { documentKey, SalesOrderField, type WorkDocument } from './DocumentField';
import { HeldStockList } from './HeldStockList';
import { useHeldStock } from './use-held-stock';
import { useWorkSession } from './use-work-session';
import { useWorkSubmit } from './use-work-submit';
import { WorkBench } from './WorkBench';
import type { WorkAnswer, WorkPanelProps } from './work-types';

/** What the page reads of a sales order: never its prices, which the answer also carries. */
interface SalesOrderWork {
    order: { status: ErpSalesOrderStatusCode; lines: readonly { id: string; lineNo: number; itemId: string; outstandingQuantity: string }[] };
}

export function PickPanel({ document, onDocument, ...panel }: WorkPanelProps & { document: WorkDocument | null; onDocument: (next: WorkDocument | null) => void }) {
    return (
        <div className="space-y-section">
            <SalesOrderField id="erp-work-sale" warehouseId={panel.warehouseId} value={document} onChange={onDocument} />
            {document?.kind === 'sale' && <PickOrder key={documentKey(document)} orderId={document.id} {...panel} />}
        </div>
    );
}

function PickOrder({ orderId, warehouseId, bins, disabled, onDone, onDirty, onStartOver }: WorkPanelProps & { orderId: string }) {
    const t = useErpT();
    const read = useTenantSWR<SalesOrderWork>(`/erp/sales-orders/${orderId}`);
    const { held, failed, reload } = useHeldStock(orderId);
    const lines = useMemo(
        () => (read.data?.order.lines ?? []).map((l): WorkLine => ({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, lotCode: null, serialCode: null, open: l.outstandingQuantity }))
            .filter((l) => quantityOf(l.open) > BigInt(0)),
        [read.data],
    );
    const names = useItemNames(useMemo(() => lines.map((l) => l.itemId), [lines]));
    const session = useWorkSession({ mode: 'PICK', lines, held: held ?? [], bins, onDirty });
    const again = () => {
        void read.mutate();
        void reload();
    };
    const submit = useWorkSubmit('erp-dispatch', again);
    const [planning, setPlanning] = useState(false);

    if (!read.data || !held) {
        return read.error || failed
            ? <InlineNotice variant="error" id="erp-work-document-error">{t('erp.inventory.loadFailed')}</InlineNotice>
            : <p className="text-sm text-content-muted">{t('erp.inventory.loading')}</p>;
    }
    if (!ERP_SALES_ORDER_OPEN.includes(read.data.order.status)) {
        return <InlineNotice variant="info" id="erp-work-not-sendable">{t('erp.warehouseWork.notSendable')}</InlineNotice>;
    }

    const finish = (answer: WorkAnswer | null) => {
        if (!answer) return;
        void read.mutate();
        onDone({ kind: 'dispatched', movementId: answer.movement.id, movementNumber: answer.movement.movementNumber, transferNumber: null });
    };
    async function send(entries: readonly WorkEntry[], documentRef: string | null) {
        submit.setError(null);
        // What the order holds is read again here: somebody may have held or let go of stock since.
        let current = await reload();
        if (!current) return submit.setError(t('erp.warehouseWork.readFailed'));
        let plan = planPick(entries, current);
        if (plan.shortages.length > 0) {
            if (!await submit.prepare(`/erp/sales-orders/${orderId}/reservations`, { lines: plan.shortages })) return;
            current = await reload();
            if (!current) return submit.setError(t('erp.warehouseWork.readFailed'));
            plan = planPick(entries, current);
            void read.mutate();
            if (plan.shortages.length > 0) return submit.setError(t('erp.warehouseWork.heldLess'));
        }
        finish(await submit.send<WorkAnswer>(`/erp/sales-orders/${orderId}/dispatches`, { reservations: plan.uses, ...(documentRef ? { documentRef } : {}) }));
    }
    const busy = planning || submit.sending;
    return (
        <WorkBench
            id="erp-pick"
            mode="PICK"
            warehouseId={warehouseId}
            bins={bins}
            session={session}
            submit={{ ...submit, sending: busy }}
            lines={lines}
            held={held}
            names={names}
            submitLabel={t('erp.warehouseWork.dispatch')}
            referenceLabel={t('erp.warehouseWork.dispatchReference')}
            disabled={disabled}
            after={
                <HeldStockList orderId={orderId} held={held} names={names} locked={busy || submit.unanswered || disabled} onAdd={(h) => void session.addHeld(h)} onReleased={again} />
            }
            onSubmit={async (entries, documentRef) => {
                setPlanning(true);
                try {
                    await send(entries, documentRef);
                } finally {
                    setPlanning(false);
                }
            }}
            onResend={async () => finish(await submit.resend<WorkAnswer>())}
            onStartOver={onStartOver}
        />
    );
}
