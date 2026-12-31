'use client';

/**
 * One purchase order beside the list (Inflect Business P25.3d1): who sells
 * the goods and where they go, each line with what was ordered, received,
 * sent back and is still expected, who decides it, the receipts and returns
 * booked against it, and the supplier's bills compared with it.
 *
 * Every act is offered as the server decides it (`can`), names the version on
 * screen, and the order is read again after each. Quantities received are in
 * the item's own unit, as stock keeps them; the line also says how it was
 * ordered.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Check, PackageCheck, Pencil, Send, Undo2, X } from 'lucide-react';
import { useToast } from '@/components/ui/hooks';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import type { ErpBillMatchListRow, ErpPurchaseOrderDeskView, ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { Wire } from '@/lib/erp/ledger-ui';
import {
    BILL_MATCH_STATE_VARIANT,
    billMatchListPath,
    matchHoldsBill,
    PURCHASE_CANCEL_CODE_VALUES,
    PURCHASE_CLOSE_CODE_VALUES,
    PURCHASE_ORDER_STATUS_VARIANT,
    PURCHASE_RETURN_CODE_VALUES,
    purchaseMoneyText,
    quantityText,
    unitPriceText,
} from '@/lib/erp/purchasing-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { codeOptions } from './_shared/Picker';
import { ReasonModal, type ReasonAct } from './_shared/ReasonModal';
import type { ErpPage } from './_shared/use-erp-list';
import { useMemberName, usePurchasingT } from './_shared/use-purchasing-ui';
import { ApproveOrderModal } from './ApproveOrderModal';
import { GoodsModal } from './GoodsModal';
import { PurchaseOrderModal } from './PurchaseOrderModal';
import { SubmitOrderModal } from './SubmitOrderModal';

type OrderWire = Wire<ErpPurchaseOrderDeskView>;
type Dialog = 'edit' | 'submit' | 'approve' | 'sendBack' | 'cancel' | 'close' | 'receive' | 'return';

export function PurchaseOrderSheet({
    orderId,
    desk,
    onClose,
    onChanged,
}: {
    orderId: string;
    desk: Wire<ErpPurchasingDesk>;
    onClose: () => void;
    /** The order moved: the list reads again. */
    onChanged: () => void;
}) {
    const t = usePurchasingT();
    const toast = useToast();
    const memberName = useMemberName(t('common.unknownMember'));
    const { data: order, error, mutate } = useTenantSWR<OrderWire>(`/erp/purchasing/orders/${orderId}`);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const close = () => setDialog(null);
    const reread = () => void mutate();
    const done = (what: string) => () => {
        close();
        reread();
        onChanged();
        toast.success(t(`order.done.${what}`));
    };

    const title = order?.orderLabel ?? t('order.loading');
    const reason = (id: 'sendBack' | 'cancel' | 'close', label: string): ReasonAct | null => {
        if (!order) return null;
        const act = {
            sendBack: { values: PURCHASE_RETURN_CODE_VALUES, codes: 'returnCode', path: 'return', body: (code: string) => ({ decisionCode: code }) },
            cancel: { values: PURCHASE_CANCEL_CODE_VALUES, codes: 'cancelCode', path: 'cancel', body: (code: string) => ({ cancelCode: code }) },
            close: { values: PURCHASE_CLOSE_CODE_VALUES, codes: 'closeCode', path: 'close', body: (code: string) => ({ closeCode: code }) },
        }[id];
        return {
            id: `erp-purchase-${id}`,
            title: t(`${id}.title`, { order: label }),
            description: t(`${id}.description`),
            reasonLabel: t('field.reason'),
            options: codeOptions(act.values, (v) => t(`${act.codes}.${v}`)),
            confirmLabel: t(`${id}.confirm`),
            destructive: id !== 'sendBack',
            path: `/erp/purchasing/orders/${order.id}/${act.path}`,
            body: (code) => ({ expectedVersion: order.version, ...act.body(code) }),
        };
    };

    return (
        <Sheet open onOpenChange={(next: boolean) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={order?.supplier?.legalName} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-purchase-order-sheet" data-testid="erp-purchase-order-sheet">
                    {error && !order && (
                        <InlineNotice variant="error" id="erp-purchase-order-error">
                            {t('order.loadFailed')}
                        </InlineNotice>
                    )}
                    {!order && !error && <p className="text-sm text-content-muted">{t('order.loading')}</p>}
                    {order && (
                        <>
                            <div className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={PURCHASE_ORDER_STATUS_VARIANT[order.status]} id="erp-purchase-order-status">
                                    {t(`orderStatus.${order.status}`)}
                                </StatusBadge>
                                {order.can.submit && (
                                    <Button variant="secondary" size="sm" icon={<Send />} onClick={() => setDialog('submit')} id="erp-purchase-order-submit">
                                        {t('submit.action')}
                                    </Button>
                                )}
                                {order.can.approve && (
                                    <Button variant="secondary" size="sm" icon={<Check />} onClick={() => setDialog('approve')} id="erp-purchase-order-approve">
                                        {t('approve.action')}
                                    </Button>
                                )}
                                {order.can.sendBack && (
                                    <Button variant="secondary" size="sm" icon={<Undo2 />} onClick={() => setDialog('sendBack')} id="erp-purchase-order-send-back">
                                        {t('sendBack.action')}
                                    </Button>
                                )}
                                {order.can.receive && (
                                    <Button variant="secondary" size="sm" icon={<PackageCheck />} onClick={() => setDialog('receive')} id="erp-purchase-order-receive">
                                        {t('goods.receive.action')}
                                    </Button>
                                )}
                                {order.can.returnGoods && (
                                    <Button variant="secondary" size="sm" icon={<Undo2 />} onClick={() => setDialog('return')} id="erp-purchase-order-return">
                                        {t('goods.return.action')}
                                    </Button>
                                )}
                                {order.can.edit && (
                                    <Button variant="secondary" size="sm" icon={<Pencil />} onClick={() => setDialog('edit')} id="erp-purchase-order-edit">
                                        {t('order.edit')}
                                    </Button>
                                )}
                                {order.can.close && (
                                    <Button variant="secondary" size="sm" icon={<X />} onClick={() => setDialog('close')} id="erp-purchase-order-close">
                                        {t('close.action')}
                                    </Button>
                                )}
                                {order.can.cancel && (
                                    <Button variant="secondary" size="sm" icon={<X />} onClick={() => setDialog('cancel')} id="erp-purchase-order-cancel">
                                        {t('cancel.action')}
                                    </Button>
                                )}
                            </div>
                            {order.stockBlock && (
                                <InlineNotice variant="warning" id="erp-purchase-order-stock-block">
                                    {t(`order.stockBlock.${order.stockBlock}`)}
                                </InlineNotice>
                            )}
                            <OrderFacts order={order} memberName={memberName} />
                            <OrderLines order={order} />
                            <OrderMovements order={order} memberName={memberName} />
                            <OrderBills orderId={order.id} />

                            {order.can.edit && (
                                <PurchaseOrderModal desk={desk} order={order} open={dialog === 'edit'} onClose={close} onDone={done('edit')} onStale={reread} />
                            )}
                            <SubmitOrderModal desk={desk} order={order} open={dialog === 'submit'} onClose={close} onDone={done('submit')} onStale={reread} />
                            <ApproveOrderModal order={order} open={dialog === 'approve'} onClose={close} onDone={done('approve')} onStale={reread} />
                            {(['receive', 'return'] as const).map((kind) => (
                                <GoodsModal key={kind} kind={kind} order={order} open={dialog === kind} onClose={close} onDone={done(kind)} onStale={reread} />
                            ))}
                            {(['sendBack', 'cancel', 'close'] as const).map((id) => {
                                const act = reason(id, order.orderLabel);
                                return act && <ReasonModal key={id} act={act} open={dialog === id} onClose={close} onDone={done(id)} onStale={reread} />;
                            })}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

type MemberName = (userId: string | null) => string;

/** Who sells it, where it goes, and how far its approval has come. */
function OrderFacts({ order, memberName }: { order: OrderWire; memberName: MemberName }) {
    const t = usePurchasingT();
    const facts: Array<[key: string, value: string | null]> = [
        ['supplier', order.supplier?.legalName ?? t('common.unknownSupplier')],
        ['warehouse', order.warehouse?.warehouseLabel ?? '—'],
        ['expectedDay', formatDate(order.expectedDay)],
        ['written', t('order.byAt', { who: memberName(order.createdByUserId), when: formatDateTime(order.createdAt) })],
        ['revised', order.revisedByUserId && memberName(order.revisedByUserId)],
        ['submitted', order.submittedAt && t('order.byAt', { who: memberName(order.submittedByUserId), when: formatDateTime(order.submittedAt) })],
        ['decidedBy', order.status === 'SUBMITTED' ? (order.approverUserId ? memberName(order.approverUserId) : t('order.anyApprover')) : null],
        ['approved', order.approvedAt && t('order.byAt', { who: memberName(order.approvedByUserId), when: formatDateTime(order.approvedAt) })],
        [
            'sentBack',
            order.returnedAt && order.decisionCode
                ? t('order.byAtBecause', {
                      who: memberName(order.returnedByUserId),
                      when: formatDateTime(order.returnedAt),
                      reason: t(`returnCode.${order.decisionCode}`),
                  })
                : null,
        ],
        [
            order.status === 'CANCELLED' ? 'cancelled' : 'closed',
            order.endedAt && (order.cancelCode || order.closeCode)
                ? t('order.byAtBecause', {
                      who: memberName(order.endedByUserId),
                      when: formatDateTime(order.endedAt),
                      reason: order.cancelCode ? t(`cancelCode.${order.cancelCode}`) : t(`closeCode.${order.closeCode}`),
                  })
                : null,
        ],
    ];
    return (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]" id="erp-purchase-order-facts">
            {facts.map(([key, value]) =>
                value ? (
                    <div key={key} className="contents">
                        <dt className="text-content-muted">{t(`field.${key}`)}</dt>
                        <dd data-testid={`erp-purchase-order-fact-${key}`}>{value}</dd>
                    </div>
                ) : null,
            )}
        </dl>
    );
}

/** Each line: how it was ordered, and what stock has received, sent back and still expects. */
function OrderLines({ order }: { order: OrderWire }) {
    const t = usePurchasingT();
    const locale = useLocale();
    const money = (minor: number) => purchaseMoneyText(minor, order.currency, locale);
    return (
        <section aria-labelledby="erp-purchase-order-lines-title" className="space-y-default">
            <Heading level={3} id="erp-purchase-order-lines-title">
                {t('field.lines')}
            </Heading>
            <ol className="space-y-compact" id="erp-purchase-order-lines">
                {order.lines.map((l) => {
                    const base = l.item.unit?.unitCode ?? '';
                    const ordered = {
                        sku: l.supplierSku ? `${l.item.sku} (${l.supplierSku})` : l.item.sku,
                        quantity: quantityText(l.quantityText, locale),
                        unit: l.unitCode,
                    };
                    const figures = [
                        ['ordered', l.baseQuantity],
                        ['received', l.receivedQuantity],
                        ['returned', l.returnedQuantity],
                        ['remaining', l.remainingQuantity],
                    ] as const;
                    return (
                        <ShadedRow as="li" key={l.id} className="space-y-tight text-sm" data-testid="erp-purchase-order-line">
                            <div className="flex flex-wrap items-baseline justify-between gap-compact">
                                <span className="min-w-0 break-words text-content-default">
                                    {l.item.itemLabel}
                                    <span className="block text-xs text-content-muted">
                                        {l.unitPrice === null
                                            ? t('order.lineOrderedNoPrice', ordered)
                                            : t('order.lineOrdered', { ...ordered, price: unitPriceText(l.unitPrice, order.currency, locale) })}
                                    </span>
                                </span>
                                {l.netMinor !== null && <span className="whitespace-nowrap tabular-nums text-content-default">{money(l.netMinor)}</span>}
                            </div>
                            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs md:grid-cols-4">
                                {figures.map(([key, quantity]) => (
                                    <div key={key}>
                                        <dt className="text-content-muted">{t(`order.figure.${key}`)}</dt>
                                        <dd className="tabular-nums text-content-default" data-testid={`erp-purchase-order-line-${key}`}>
                                            {t('common.quantity', { quantity: quantityText(quantity, locale), unit: base })}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        </ShadedRow>
                    );
                })}
            </ol>
            {order.netMinor === null || order.vatMinor === null || order.grossMinor === null ? (
                <p className="text-right text-sm text-content-muted" id="erp-purchase-order-prices-not-shown">
                    {t('common.pricesNotShown')}
                </p>
            ) : (
                <dl className="ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" id="erp-purchase-order-totals">
                    <dt className="text-content-muted">{t('field.net')}</dt>
                    <dd className="text-right tabular-nums">{money(order.netMinor)}</dd>
                    <dt className="text-content-muted">{t('field.vat')}</dt>
                    <dd className="text-right tabular-nums">{money(order.vatMinor)}</dd>
                    <dt className="font-medium text-content-default">{t('field.gross')}</dt>
                    <dd className="text-right font-semibold tabular-nums">{money(order.grossMinor)}</dd>
                </dl>
            )}
        </section>
    );
}

/** What arrived and what went back, newest first, as the stock ledger recorded it. */
function OrderMovements({ order, memberName }: { order: OrderWire; memberName: MemberName }) {
    const t = usePurchasingT();
    const locale = useLocale();
    const lineOf = new Map(order.lines.map((l) => [l.id, l]));
    return (
        <section aria-labelledby="erp-purchase-order-receipts-title" className="space-y-default">
            <Heading level={3} id="erp-purchase-order-receipts-title">
                {t('order.receipts')}
            </Heading>
            {order.receipts.length === 0 ? (
                <p className="text-sm text-content-muted" id="erp-purchase-order-no-receipts">
                    {t('order.nothingReceived')}
                </p>
            ) : (
                <ol className="space-y-compact" id="erp-purchase-order-receipts">
                    {order.receipts.map((r) => (
                        <ShadedRow as="li" key={r.id} className="space-y-tight text-sm" data-testid="erp-purchase-order-receipt">
                            <div className="flex flex-wrap items-center gap-compact">
                                <span className="font-medium text-content-default">
                                    {t(r.kind === 'SUPPLIER_RETURN' ? 'order.movement.return' : 'order.movement.receipt', { number: r.movementNumber })}
                                </span>
                                {r.undoneByMovementId && (
                                    <StatusBadge variant="neutral" size="sm">
                                        {t('order.undone')}
                                    </StatusBadge>
                                )}
                            </div>
                            <p className="text-xs text-content-muted">
                                {t('order.byAt', { who: memberName(r.createdByUserId), when: formatDateTime(r.occurredAt) })}
                                {r.documentRef ? ` · ${r.documentRef}` : ''}
                            </p>
                            <ul className="text-xs text-content-default">
                                {r.lines.map((l, index) => {
                                    const line = l.orderLineId ? lineOf.get(l.orderLineId) : undefined;
                                    return (
                                        <li key={`${l.orderLineId}-${index}`}>
                                            {line?.item.itemLabel ?? '—'}:{' '}
                                            {t('common.quantity', { quantity: quantityText(l.quantity, locale), unit: line?.item.unit?.unitCode ?? '' })}
                                        </li>
                                    );
                                })}
                            </ul>
                        </ShadedRow>
                    ))}
                </ol>
            )}
            {order.moreReceipts && <p className="text-xs text-content-muted">{t('order.moreReceipts')}</p>}
        </section>
    );
}

/** The supplier's bills compared with this order, each opening its comparison. */
function OrderBills({ orderId }: { orderId: string }) {
    const t = usePurchasingT();
    const tenantHref = useTenantHref();
    const { data, error } = useTenantSWR<ErpPage<Wire<ErpBillMatchListRow>>>(billMatchListPath({ order: orderId }));
    if (error && !data) {
        return (
            <InlineNotice variant="error" id="erp-purchase-order-bills-error">
                {t('order.billsFailed')}
            </InlineNotice>
        );
    }
    if (!data || data.items.length === 0) return null;
    return (
        <section aria-labelledby="erp-purchase-order-bills-title" className="space-y-default">
            <Heading level={3} id="erp-purchase-order-bills-title">
                {t('order.bills')}
            </Heading>
            <ul className="space-y-compact" id="erp-purchase-order-bills">
                {data.items.map((m) => (
                    <ShadedRow as="li" key={m.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                        <Link href={tenantHref(`/erp/purchasing/bill-matches?match=${m.id}`)} className="font-medium text-content-info hover:underline">
                            {m.billNumber ?? t('matches.unnamedBill')}
                        </Link>
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={BILL_MATCH_STATE_VARIANT[m.state]} size="sm">
                                {t(`matchState.${m.state}`)}
                            </StatusBadge>
                            {matchHoldsBill(m) && !m.posted && <span className="text-xs text-content-error">{t('matches.held')}</span>}
                        </span>
                    </ShadedRow>
                ))}
            </ul>
        </section>
    );
}
