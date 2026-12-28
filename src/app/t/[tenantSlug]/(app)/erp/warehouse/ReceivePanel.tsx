'use client';

/**
 * Taking goods in (Inflect Business P25.2c): against a purchase order, or a
 * transfer from another warehouse. An order's lots and serial numbers are
 * typed here for the first time; a transfer already knows its own.
 */
import { useMemo } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { quantityOf } from '@/lib/erp/quantity';
import { workBodyLines, type WorkEntry, type WorkLine } from '@/lib/erp/warehouse-work-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { TransferDetail } from '../_shared/stock-types';
import { useErpT, useItemNames } from '../_shared/use-erp-ui';
import { ArrivalField, documentKey, type WorkDocument } from './DocumentField';
import { useWorkSession } from './use-work-session';
import { useWorkSubmit } from './use-work-submit';
import { WorkBench } from './WorkBench';
import type { WorkAnswer, WorkPanelProps } from './work-types';

/** What the page reads of a purchase order: never its prices, which the answer also carries. */
interface PurchaseOrderWork {
    status: string;
    lines: readonly { id: string; lineNo: number; itemId: string; remainingQuantity: string }[];
}

const RECEIVABLE = ['APPROVED', 'PARTIALLY_RECEIVED'];
const stillOpen = (line: { open: string }) => quantityOf(line.open) > BigInt(0);

export function ReceivePanel({ document, onDocument, ...panel }: WorkPanelProps & { document: WorkDocument | null; onDocument: (next: WorkDocument | null) => void }) {
    return (
        <div className="space-y-section">
            <ArrivalField id="erp-work-arrival" warehouseId={panel.warehouseId} value={document} onChange={onDocument} />
            {document?.kind === 'purchase' && <OrderReceipt key={documentKey(document)} orderId={document.id} {...panel} />}
            {document?.kind === 'transfer' && <TransferReceipt key={documentKey(document)} transferId={document.id} {...panel} />}
        </div>
    );
}

function OrderReceipt({ orderId, ...panel }: WorkPanelProps & { orderId: string }) {
    const t = useErpT();
    const read = useTenantSWR<PurchaseOrderWork>(`/erp/purchasing/orders/${orderId}`);
    const lines = useMemo(
        () => (read.data?.lines ?? []).map((l): WorkLine => ({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, lotCode: null, serialCode: null, open: l.remainingQuantity })).filter(stillOpen),
        [read.data],
    );
    if (read.data && !RECEIVABLE.includes(read.data.status)) return <InlineNotice variant="info" id="erp-work-not-receivable">{t('erp.warehouseWork.notReceivable')}</InlineNotice>;
    return <Receipt mode="ORDER_RECEIPT" path={`/erp/purchasing/orders/${orderId}/receipts`} read={read} lines={lines} {...panel} />;
}

function TransferReceipt({ transferId, ...panel }: WorkPanelProps & { transferId: string }) {
    const read = useTenantSWR<TransferDetail>(`/erp/inventory/transfers/${transferId}`);
    const lines = useMemo(
        () => (read.data?.lines ?? []).map((l): WorkLine => ({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, lotCode: l.lotCode, serialCode: l.serialCode, open: l.receivable })).filter(stillOpen),
        [read.data],
    );
    return <Receipt mode="TRANSFER_RECEIPT" path={`/erp/inventory/transfers/${transferId}/receipts`} read={read} lines={lines} {...panel} />;
}

function Receipt({ mode, path, read, lines, warehouseId, bins, disabled, onDone, onDirty, onStartOver }: WorkPanelProps & {
    mode: 'ORDER_RECEIPT' | 'TRANSFER_RECEIPT';
    path: string;
    read: { data?: unknown; error?: unknown; mutate: () => unknown };
    lines: readonly WorkLine[];
}) {
    const t = useErpT();
    const names = useItemNames(useMemo(() => lines.map((l) => l.itemId), [lines]));
    const session = useWorkSession({ mode, lines, bins, onDirty });
    const submit = useWorkSubmit('erp-receive', () => void read.mutate());
    if (!read.data) {
        return read.error
            ? <InlineNotice variant="error" id="erp-work-document-error">{t('erp.inventory.loadFailed')}</InlineNotice>
            : <p className="text-sm text-content-muted">{t('erp.inventory.loading')}</p>;
    }
    const finish = (answer: WorkAnswer | null) => {
        if (!answer) return;
        void read.mutate();
        onDone({ kind: 'received', movementId: answer.movement.id, movementNumber: answer.movement.movementNumber, transferNumber: null });
    };
    const send = async (entries: readonly WorkEntry[], documentRef: string | null) =>
        finish(await submit.send<WorkAnswer>(path, { lines: workBodyLines(entries, mode), ...(documentRef ? { documentRef } : {}) }));
    return (
        <WorkBench
            id="erp-receive"
            mode={mode}
            warehouseId={warehouseId}
            bins={bins}
            session={session}
            submit={submit}
            lines={lines}
            names={names}
            submitLabel={t('erp.warehouseWork.receive')}
            referenceLabel={t('erp.warehouseWork.receiptReference')}
            disabled={disabled}
            onSubmit={(entries, documentRef) => void send(entries, documentRef)}
            onResend={async () => finish(await submit.resend<WorkAnswer>())}
            onStartOver={onStartOver}
        />
    );
}
