'use client';

/**
 * One sales order beside the list (Inflect Business P25.3d2): what was agreed
 * with the customer, how much of each line is held, sent, delivered and back,
 * every movement of its goods, and the invoice requests that name it.
 *
 * Each act is offered as the server decides it (`can`) and opens its own
 * dialog; the order is read again after every one, and no figure here is
 * worked out ahead of the answer. When somebody else changed the order while
 * a dialog was open, the dialog closes and the sheet says so: the person
 * looks at the order as it is and acts again. Sending goods moves stock; an
 * invoice does not, and neither does the other.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useToast } from '@/components/ui/hooks';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CancelOrderModal } from './CancelOrderModal';
import { CloseOrderModal } from './CloseOrderModal';
import { ConfirmOrderModal } from './ConfirmOrderModal';
import { HeldStockModal } from './HeldStockModal';
import { OutcomeModal } from './OutcomeModal';
import { ReserveModal } from './ReserveModal';
import { ReturnModal } from './ReturnModal';
import { SalesOrderFormModal } from './SalesOrderFormModal';
import { SalesOrderLines } from './SalesOrderLines';
import { SalesOrderMovements } from './SalesOrderMovements';
import {
    basisPointsToPercent, decimalText, isPositive, SALES_ORDER_STATUS_VARIANT, salesMoneyText, salesOrderPath,
    type SalesOrderDetail, type SalesOrderMovementRow,
} from './sales-orders-ui';

/** The acts with a button of their own, in the order an order goes through them. */
const ACTS = ['edit', 'confirm', 'reserve', 'dispatch', 'release', 'returnFromCustomer', 'returnUndelivered', 'cancel', 'close'] as const;
type Act = (typeof ACTS)[number];
type Open = { act: Act } | { act: 'outcome'; movement: SalesOrderMovementRow } | null;

/** Whether a reservation left part of the order without stock, as its answer says. */
function leftShort(answer: unknown): boolean {
    const lines = (answer as { order?: Pick<SalesOrderDetail['order'], 'lines'> } | null)?.order?.lines ?? [];
    return lines.some((l) => isPositive(l.unreservedQuantity));
}

export function SalesOrderSheet({ orderId, onClose, onChanged }: { orderId: string; onClose: () => void; /** The order moved: the list reads again. */ onChanged: () => void }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const { data, error, mutate } = useTenantSWR<SalesOrderDetail>(salesOrderPath(orderId));
    const [open, setOpen] = useState<Open>(null);
    const [changedMeanwhile, setChangedMeanwhile] = useState(false);
    const [short, setShort] = useState(false);

    const readAgain = () => {
        void mutate();
        onChanged();
    };
    const show = (next: Open) => {
        setChangedMeanwhile(false);
        setShort(false);
        setOpen(next);
    };
    const dialog = {
        onClose: () => setOpen(null),
        onDone: (answer: unknown) => {
            if (open) toast.success(t(`erp.salesOrders.done.${open.act}`));
            setShort(open?.act === 'reserve' && leftShort(answer));
            setOpen(null);
            readAgain();
        },
        onChangedMeanwhile: (stale: boolean) => {
            readAgain();
            if (!stale) return;
            setOpen(null);
            setChangedMeanwhile(true);
        },
    };

    const order = data?.order ?? null;
    const title = order ? t('erp.salesOrders.sheet.title', { order: order.orderLabel }) : t('erp.salesOrders.sheet.loading');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={data?.desk.customer?.legalName} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-sales-order-sheet">
                    {error && !data && (
                        <InlineNotice variant="error" id="erp-sales-order-sheet-error">
                            {t('erp.salesOrders.loadFailed')}
                        </InlineNotice>
                    )}
                    {!data && !error && <p className="text-sm text-content-muted">{t('erp.salesOrders.sheet.loading')}</p>}
                    {data && order && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={SALES_ORDER_STATUS_VARIANT[order.status]} id="erp-sales-order-sheet-status">
                                        {t(`erp.salesOrders.status.${order.status}`)}
                                    </StatusBadge>
                                    {ACTS.filter((act) => data.can[act]).map((act) => (
                                        <Button key={act} variant="secondary" size="sm" onClick={() => show({ act })} id={`erp-sales-order-act-${act}`}>
                                            {t(`erp.salesOrders.act.${act}`)}
                                        </Button>
                                    ))}
                                </div>
                                {changedMeanwhile && (
                                    <InlineNotice variant="warning" id="erp-sales-order-changed">
                                        {t('erp.salesOrders.changedMeanwhile')}
                                    </InlineNotice>
                                )}
                                {short && (
                                    <InlineNotice variant="warning" id="erp-sales-order-short">
                                        {t('erp.salesOrders.reserve.short')}
                                    </InlineNotice>
                                )}
                                {data.can.confirmRule && (
                                    <p className="text-xs text-content-muted" id="erp-sales-order-who-confirms">
                                        {t(`erp.salesOrders.confirm.who.${data.can.confirmRefusal ?? data.can.confirmRule}`)}
                                    </p>
                                )}
                                {(data.can.releaseBeforeCancel || data.can.releaseBeforeClose) && (
                                    <p className="text-xs text-content-muted" id="erp-sales-order-release-first">
                                        {t(data.can.releaseBeforeCancel ? 'erp.salesOrders.cancel.releaseFirst' : 'erp.salesOrders.close.releaseFirst')}
                                    </p>
                                )}
                                {!data.desk.complete && <InlineNotice variant="warning">{t('erp.salesOrders.sheet.incomplete')}</InlineNotice>}
                                <InlineNotice variant="info" id="erp-sales-order-stock-note">
                                    {t('erp.salesOrders.stockNote')}
                                </InlineNotice>
                            </div>

                            <OrderFacts detail={data} />

                            <section aria-labelledby="erp-sales-order-lines-title" className="space-y-default">
                                <Heading level={3} id="erp-sales-order-lines-title">
                                    {t('erp.salesOrders.lines.title')}
                                </Heading>
                                <SalesOrderLines detail={data} />
                                <OrderTotals order={order} />
                            </section>

                            <section aria-labelledby="erp-sales-order-movements-title" className="space-y-default">
                                <Heading level={3} id="erp-sales-order-movements-title">
                                    {t('erp.salesOrders.movements.title')}
                                </Heading>
                                <SalesOrderMovements detail={data} onRecordOutcome={(movement) => show({ act: 'outcome', movement })} />
                            </section>

                            <InvoiceRequests detail={data} />

                            {open?.act === 'edit' && <SalesOrderFormModal {...dialog} detail={data} />}
                            {open?.act === 'confirm' && <ConfirmOrderModal {...dialog} order={order} />}
                            {open?.act === 'cancel' && <CancelOrderModal {...dialog} order={order} />}
                            {open?.act === 'close' && <CloseOrderModal {...dialog} order={order} />}
                            {open?.act === 'reserve' && <ReserveModal {...dialog} detail={data} />}
                            {open?.act === 'dispatch' && <HeldStockModal {...dialog} detail={data} mode="dispatch" />}
                            {open?.act === 'release' && <HeldStockModal {...dialog} detail={data} mode="release" />}
                            {open?.act === 'returnFromCustomer' && <ReturnModal {...dialog} detail={data} kind="CUSTOMER" />}
                            {open?.act === 'returnUndelivered' && <ReturnModal {...dialog} detail={data} kind="UNDELIVERED" />}
                            {open?.act === 'outcome' && <OutcomeModal {...dialog} order={order} movement={open.movement} />}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

function OrderFacts({ detail: { order, desk } }: { detail: SalesOrderDetail }) {
    const t = useTranslations('modules');
    const facts: Array<[string, string]> = [
        ['customer', desk.customer ? `${desk.customer.legalName} · ${desk.customer.customerNumber}` : t('erp.salesOrders.notShown')],
        ['customerOrderRef', order.customerOrderRef ?? '—'],
        ['orderedDay', formatDate(order.orderedDay)],
        ['warehouse', desk.warehouse ? `${desk.warehouse.warehouseCode} · ${desk.warehouse.warehouseLabel}` : t('erp.salesOrders.notShown')],
        ['outlet', order.outletRef ? `${order.outletRef}${order.outletShopId ? ` · ${order.outletShopId}` : ''}` : '—'],
        ['confirmedAt', order.confirmedAt && order.confirmRule ? `${formatDateTime(order.confirmedAt)} · ${t(`erp.salesOrders.confirm.under.${order.confirmRule}`)}` : '—'],
    ];
    if (order.cancelledAt && order.cancelCode) facts.push(['cancelled', `${t(`erp.salesOrders.cancelCode.${order.cancelCode}`)} · ${formatDateTime(order.cancelledAt)}`]);
    if (order.closedAt && order.closeCode) facts.push(['closed', `${t(`erp.salesOrders.closeCode.${order.closeCode}`)} · ${formatDateTime(order.closedAt)}`]);
    if (order.orderClosingNote) facts.push(['closingNote', order.orderClosingNote]);
    return (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]" id="erp-sales-order-facts">
            {facts.map(([key, value]) => (
                <div key={key} className="contents">
                    <dt className="text-content-muted">{t(`erp.salesOrders.field.${key}`)}</dt>
                    <dd className="min-w-0 break-words text-content-default">{value}</dd>
                </div>
            ))}
        </dl>
    );
}

function OrderTotals({ order }: { order: SalesOrderDetail['order'] }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const money = (minor: number) => salesMoneyText(minor, order.currency, locale);
    if (order.netMinor === null || order.grossMinor === null || order.byRate === null) {
        return (
            <p className="text-right text-sm text-content-muted" id="erp-sales-order-prices-not-shown">
                {t('erp.salesOrders.pricesNotShown')}
            </p>
        );
    }
    return (
        <dl className="ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" id="erp-sales-order-totals">
            <dt className="text-content-muted">{t('erp.salesOrders.total.net')}</dt>
            <dd className="text-right tabular-nums">{money(order.netMinor)}</dd>
            {order.byRate.map((r) => (
                <div key={r.vatRateBp} className="contents">
                    <dt className="text-content-muted">{t('erp.salesOrders.total.vatAt', { rate: decimalText(basisPointsToPercent(r.vatRateBp), locale) })}</dt>
                    <dd className="text-right tabular-nums">{money(r.vatMinor)}</dd>
                </div>
            ))}
            <dt className="font-medium text-content-default">{t('erp.salesOrders.total.gross')}</dt>
            <dd className="text-right font-semibold tabular-nums" id="erp-sales-order-gross">
                {money(order.grossMinor)}
            </dd>
        </dl>
    );
}

function InvoiceRequests({ detail: { invoiceRequests } }: { detail: SalesOrderDetail }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    return (
        <section aria-labelledby="erp-sales-order-invoices-title" className="space-y-compact" id="erp-sales-order-invoices">
            <Heading level={3} id="erp-sales-order-invoices-title">
                {t('erp.salesOrders.invoices.title')}
            </Heading>
            {invoiceRequests === null && <p className="text-sm text-content-muted">{t('erp.salesOrders.invoices.notYours')}</p>}
            {invoiceRequests?.length === 0 && <p className="text-sm text-content-muted">{t('erp.salesOrders.invoices.nothing')}</p>}
            {invoiceRequests?.map((r) => (
                <ShadedRow key={r.id} className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                    <span className="min-w-0 text-content-default">
                        {t(`erp.salesOrders.invoices.status.${r.status}`)}
                        <span className="block text-xs text-content-muted">{t(`erp.salesOrders.invoices.issuer.${r.issuer}`)}</span>
                    </span>
                    <span className="whitespace-nowrap tabular-nums">{salesMoneyText(r.grossMinor, r.currency, locale)}</span>
                </ShadedRow>
            ))}
        </section>
    );
}
