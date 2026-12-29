'use client';

/**
 * Which document the work follows (Inflect Business P25.2c): the open ones
 * of this warehouse, searched by number. Each status is its own read, newest
 * first; when a list is longer than one read, that is said rather than
 * leaving an older document out unmentioned.
 */
import { useMemo } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { erpPath, INVENTORY_OPTIONS_LIMIT } from '@/lib/erp/inventory-ui';
import { stockTransferLabel } from '@/lib/erp/stock-transfers';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { SelectField, type SelectChoice } from '../_shared/SelectField';
import type { ErpPage, TransferRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';

/** What the page reads of an order: never its prices, which the answers also carry. */
interface PurchaseOrderChoice { id: string; orderLabel: string; expectedDay: string }
interface SalesOrderChoice { id: string; orderLabel: string; customerOrderRef: string | null; orderedDay: string }

export type WorkDocument = { kind: 'transfer' | 'purchase' | 'sale'; id: string };
export const documentKey = (d: WorkDocument | null): string => (d ? `${d.kind}:${d.id}` : '');

function documentOf(key: string): WorkDocument | null {
    const [kind, id] = key.split(':');
    return (kind === 'transfer' || kind === 'purchase' || kind === 'sale') && id ? { kind, id } : null;
}

function DocumentChoice({ id, label, hint, options, reads, value, onChange, emptyText }: {
    id: string;
    label: string;
    hint: string;
    options: SelectChoice[];
    reads: readonly { data?: ErpPage<unknown>; error?: unknown }[];
    value: WorkDocument | null;
    onChange: (next: WorkDocument | null) => void;
    emptyText: string;
}) {
    const t = useErpT();
    const known = documentKey(value);
    // The open document stays named even when it is not among the ones read.
    const all = known && !options.some((o) => o.value === known) ? [{ value: known, label: t('erp.warehouseWork.openDocument') }, ...options] : options;
    return (
        <div className="space-y-compact">
            <SelectField id={id} label={label} hint={hint} options={all} value={known} onChange={(next) => onChange(documentOf(next))} search placeholder={t('erp.warehouseWork.pickDocument')} />
            {reads.some((r) => r.error) && <InlineNotice variant="error" id={`${id}-error`}>{t('erp.inventory.loadFailed')}</InlineNotice>}
            {reads.every((r) => r.data) && options.length === 0 && !value && <p className="text-sm text-content-muted" id={`${id}-empty`}>{emptyText}</p>}
            {reads.some((r) => r.data?.nextCursor) && <p className="text-sm text-content-muted">{t('erp.inventory.firstOnly', { count: INVENTORY_OPTIONS_LIMIT })}</p>}
        </div>
    );
}

/** What is on its way to this warehouse: purchase orders and transfers. */
export function ArrivalField({ id, warehouseId, value, onChange }: { id: string; warehouseId: string; value: WorkDocument | null; onChange: (next: WorkDocument | null) => void }) {
    const t = useErpT();
    const orders = (status: string) => erpPath('/erp/purchasing/orders', { status, warehouseId, limit: INVENTORY_OPTIONS_LIMIT });
    const approved = useTenantSWR<ErpPage<PurchaseOrderChoice>>(orders('APPROVED'));
    const partly = useTenantSWR<ErpPage<PurchaseOrderChoice>>(orders('PARTIALLY_RECEIVED'));
    const transfers = useTenantSWR<ErpPage<TransferRow>>(erpPath('/erp/inventory/transfers', { open: 'true', warehouseId, limit: INVENTORY_OPTIONS_LIMIT }));
    const options = useMemo(() => [
        ...[...(partly.data?.items ?? []), ...(approved.data?.items ?? [])].map((o) => ({
            value: `purchase:${o.id}`, label: t('erp.warehouseWork.purchaseChoice', { order: o.orderLabel, day: formatDate(o.expectedDay) }),
        })),
        ...(transfers.data?.items ?? []).filter((x) => x.toWarehouseId === warehouseId).map((x) => ({
            value: `transfer:${x.id}`, label: t('erp.warehouseWork.transferChoice', { transfer: stockTransferLabel(x.transferNumber), from: x.fromWarehouseCode }),
        })),
    ], [approved.data, partly.data, transfers.data, warehouseId, t]);
    return (
        <DocumentChoice
            id={id} label={t('erp.warehouseWork.arrival')} hint={t('erp.warehouseWork.arrivalHint')} options={options}
            reads={[approved, partly, transfers]} value={value} onChange={onChange} emptyText={t('erp.warehouseWork.nothingArriving')}
        />
    );
}

/** The sales orders this warehouse still has to send. */
export function SalesOrderField({ id, warehouseId, value, onChange }: { id: string; warehouseId: string; value: WorkDocument | null; onChange: (next: WorkDocument | null) => void }) {
    const t = useErpT();
    const orders = (status: string) => erpPath('/erp/sales-orders', { status, warehouseId, limit: INVENTORY_OPTIONS_LIMIT });
    const confirmed = useTenantSWR<ErpPage<SalesOrderChoice>>(orders('CONFIRMED'));
    const partly = useTenantSWR<ErpPage<SalesOrderChoice>>(orders('PARTIALLY_DISPATCHED'));
    const options = useMemo(() => [...(partly.data?.items ?? []), ...(confirmed.data?.items ?? [])].map((o) => ({
        value: `sale:${o.id}`,
        label: o.customerOrderRef
            ? t('erp.warehouseWork.saleChoiceRef', { order: o.orderLabel, reference: o.customerOrderRef, day: formatDate(o.orderedDay) })
            : t('erp.warehouseWork.saleChoice', { order: o.orderLabel, day: formatDate(o.orderedDay) }),
    })), [confirmed.data, partly.data, t]);
    return (
        <DocumentChoice
            id={id} label={t('erp.warehouseWork.saleOrder')} hint={t('erp.warehouseWork.saleOrderHint')} options={options}
            reads={[confirmed, partly]} value={value} onChange={onChange} emptyText={t('erp.warehouseWork.nothingToSend')}
        />
    );
}
