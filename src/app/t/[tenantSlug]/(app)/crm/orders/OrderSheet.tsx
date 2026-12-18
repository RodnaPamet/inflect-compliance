'use client';

/**
 * One sales order beside the list (Inflect Business P10.1b): the accepted
 * revision it orders (its lines and totals, copied when it was opened), the
 * customer's and the shop's references, the customer's confirmation, its
 * place in finance, its deliveries and returns as the stock system reported
 * them (P10.2b), the delivery notes fulfilment issued for them, each with its
 * checksum and its stored PDF (P10.3b), and its history.
 *
 * Confirming, cancelling and handing it to finance are offered as the server
 * decides them (`can`); each names the version on screen, and the order is
 * read again after each. A cancellation is final: the quote's page may open
 * a new order afterwards. Nothing here issues an invoice or sends anything
 * to the customer.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { CircleCheck, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useToast } from '@/components/ui/hooks';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMinor } from '../quotes/quote-ui';
import { CancelOrderModal } from './CancelOrderModal';
import { ConfirmOrderModal } from './ConfirmOrderModal';
import { DeliveryNotesList } from './DeliveryNotesList';
import { FulfilmentPanel } from './FulfilmentPanel';
import { ORDER_STATUS_VARIANT, orderEventDetailKey, type OrderDetailWire } from './order-ui';

type Dialog = 'confirm' | 'cancel';

export function OrderSheet({
    orderId,
    memberName,
    onClose,
    onChanged,
}: {
    orderId: string;
    memberName: (userId: string | null) => string | null;
    onClose: () => void;
    /** A confirmation, a cancellation or a hand-over was recorded: the list reads again. */
    onChanged: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const locale = useLocale();
    const toast = useToast();
    const { data, error, mutate } = useTenantSWR<OrderDetailWire>(`/crm/orders/${orderId}`);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [offering, setOffering] = useState(false);

    const order = data?.order ?? null;
    const title = order ? t('crm.orders.sheet.title', { reference: order.orderReference }) : t('crm.orders.sheet.loading');

    const changed = () => {
        setDialog(null);
        void mutate();
        onChanged();
    };

    async function offerToFinance() {
        if (!order) return;
        setOffering(true);
        const result = await crmSend<{ rows: Array<{ outcome: string; exclusion: { message: string } | null }> }>(
            apiUrl('/crm/finance/intents'),
            'POST',
            { orderIds: [order.id], documentLocale: locale.startsWith('bg') ? 'bg' : 'en' },
            t('crm.orders.offer.failed'),
        );
        setOffering(false);
        if (!result.ok) toast.error(result.message);
        else {
            const row = result.body.rows[0];
            if (row?.exclusion) toast.error(row.exclusion.message);
            else toast.success(t('crm.orders.offer.done'));
        }
        void mutate();
        onChanged();
    }

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={order?.accountName} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-order-sheet" data-testid="crm-order-sheet">
                    {error && !data && (
                        <InlineNotice variant="error" id="crm-order-sheet-error">
                            {t('crm.orders.sheet.loadFailed')}
                        </InlineNotice>
                    )}
                    {!data && !error && <p className="text-sm text-content-muted">{t('crm.orders.sheet.loading')}</p>}
                    {data && order && (
                        <>
                            <div className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={ORDER_STATUS_VARIANT[order.status]} id="crm-order-sheet-status">
                                    {t(`crm.orders.status.${order.status}`)}
                                </StatusBadge>
                                {data.can.confirm && (
                                    <Button variant="secondary" size="sm" icon={<CircleCheck />} onClick={() => setDialog('confirm')} id="crm-order-confirm">
                                        {t('crm.orders.confirm.action')}
                                    </Button>
                                )}
                                {data.can.offer && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon={<Send />}
                                        onClick={() => void offerToFinance()}
                                        loading={offering}
                                        disabled={offering}
                                        id="crm-order-offer"
                                    >
                                        {t('crm.orders.offer.action')}
                                    </Button>
                                )}
                                {data.can.cancel && (
                                    <Button variant="secondary" size="sm" icon={<X />} onClick={() => setDialog('cancel')} id="crm-order-cancel">
                                        {t('crm.orders.cancel.action')}
                                    </Button>
                                )}
                                <Link
                                    href={href(`crm/quotes/${order.quoteId}`)}
                                    className="text-sm font-medium text-content-info hover:underline"
                                    id="crm-order-open-quote"
                                >
                                    {t('crm.orders.sheet.openQuote', { reference: order.quoteReference })}
                                </Link>
                            </div>

                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                                <dt className="text-content-muted">{t('crm.orders.field.account')}</dt>
                                <dd>
                                    <Link href={href(`crm/accounts/${order.accountId}`)} className="font-medium text-content-info hover:underline">
                                        {order.accountName}
                                    </Link>
                                </dd>
                                <dt className="text-content-muted">{t('crm.orders.field.deal')}</dt>
                                <dd>
                                    <Link href={href(`crm/deals?deal=${order.dealId}`)} className="text-content-info hover:underline">
                                        {order.dealTitle}
                                    </Link>
                                </dd>
                                <dt className="text-content-muted">{t('crm.orders.field.quote')}</dt>
                                <dd>{t('crm.orders.quoteReference', { reference: order.quoteReference, revision: order.revisionNumber })}</dd>
                                <dt className="text-content-muted">{t('crm.orders.field.gross')}</dt>
                                <dd className="font-semibold tabular-nums" id="crm-order-sheet-gross">
                                    {formatQuoteMinor(order.grossMinor, order.currency, locale)}
                                </dd>
                                <dt className="text-content-muted">{t('crm.orders.field.customerReference')}</dt>
                                <dd id="crm-order-sheet-customer-reference">{order.customerReference ?? t('crm.common.notGiven')}</dd>
                                <dt className="text-content-muted">{t('crm.orders.field.shopReference')}</dt>
                                <dd id="crm-order-sheet-shop-reference">{order.shopReference ?? t('crm.common.notGiven')}</dd>
                                <dt className="text-content-muted">{t('crm.orders.field.confirmation')}</dt>
                                <dd id="crm-order-sheet-confirmation">
                                    {order.confirmedAt && order.confirmationChannel
                                        ? t('crm.orders.sheet.confirmedBy', {
                                              channel: t(`crm.orders.channel.${order.confirmationChannel}`),
                                              when: formatDateTime(order.confirmedAt),
                                          })
                                        : t('crm.orders.sheet.notConfirmed')}
                                </dd>
                                <dt className="text-content-muted">{t('crm.orders.field.opened')}</dt>
                                <dd>
                                    {t('crm.orders.sheet.openedBy', {
                                        when: formatDateTime(order.createdAt),
                                        who: memberName(order.createdByUserId) ?? t('crm.common.unknownMember'),
                                    })}
                                </dd>
                            </dl>

                            <section aria-labelledby="crm-order-finance-title" className="space-y-compact" id="crm-order-finance">
                                <Heading level={3} id="crm-order-finance-title">
                                    {t('crm.orders.finance.title')}
                                </Heading>
                                <p className="text-sm text-content-default" id="crm-order-finance-state">
                                    {data.intent
                                        ? t('crm.orders.finance.offered', {
                                              status: t(`crm.finance.status.${data.intent.status}`),
                                              when: formatDateTime(data.intent.offeredAt),
                                          })
                                        : t('crm.orders.finance.notOffered')}
                                </p>
                                <p className="text-xs text-content-muted" id="crm-order-finance-policy">
                                    {t(`crm.orders.policy.${data.orderPolicy}.hint`)}
                                </p>
                            </section>

                            <section aria-labelledby="crm-order-lines-title" className="space-y-default">
                                <Heading level={3} id="crm-order-lines-title">
                                    {t('crm.orders.lines.title')}
                                </Heading>
                                <ol className="space-y-compact" id="crm-order-lines">
                                    {data.lines.map((l) => (
                                        <ShadedRow as="li" key={l.position} className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                                            <span className="min-w-0 text-content-default">
                                                {l.lineLabel}
                                                <span className="block text-xs text-content-muted">
                                                    {t('crm.orders.lines.quantity', { quantity: l.quantity, unit: l.unitLabel })}
                                                </span>
                                            </span>
                                            <span className="whitespace-nowrap tabular-nums text-content-default">{formatQuoteMinor(l.grossMinor, order.currency, locale)}</span>
                                        </ShadedRow>
                                    ))}
                                </ol>
                                <dl className="ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" id="crm-order-totals">
                                    <dt className="text-content-muted">{t('crm.quotes.total.net')}</dt>
                                    <dd className="text-right tabular-nums">{formatQuoteMinor(order.netMinor, order.currency, locale)}</dd>
                                    <dt className="text-content-muted">{t('crm.orders.lines.tax')}</dt>
                                    <dd className="text-right tabular-nums">{formatQuoteMinor(order.taxMinor, order.currency, locale)}</dd>
                                    <dt className="font-medium text-content-default">{t('crm.quotes.total.gross')}</dt>
                                    <dd className="text-right font-semibold tabular-nums">{formatQuoteMinor(order.grossMinor, order.currency, locale)}</dd>
                                </dl>
                            </section>

                            <FulfilmentPanel
                                detail={data}
                                onRead={() => {
                                    void mutate();
                                    onChanged();
                                }}
                            />

                            <DeliveryNotesList notes={data.deliveryNotes} />

                            <section aria-labelledby="crm-order-history-title" className="space-y-default">
                                <Heading level={3} id="crm-order-history-title">
                                    {t('crm.orders.history.title')}
                                </Heading>
                                <ol className="space-y-compact" id="crm-order-history">
                                    {[...data.events].reverse().map((e) => {
                                        const detailKey = orderEventDetailKey(e);
                                        return (
                                            <ShadedRow as="li" key={e.id} className="space-y-tight text-sm">
                                                <p className="font-medium text-content-default">{t(`crm.orders.history.kind.${e.kind}`)}</p>
                                                <p className="text-xs text-content-muted">
                                                    {formatDateTime(e.createdAt)} · {memberName(e.actorUserId) ?? t('crm.common.unknownMember')}
                                                </p>
                                                {detailKey && <p className="text-xs text-content-muted">{t(detailKey)}</p>}
                                                {e.note && <p className="whitespace-pre-wrap break-words text-content-default">{e.note}</p>}
                                            </ShadedRow>
                                        );
                                    })}
                                </ol>
                            </section>

                            <p className="text-xs text-content-muted">{t('crm.orders.sheet.invoiceNote')}</p>

                            <ConfirmOrderModal order={order} open={dialog === 'confirm'} onClose={() => setDialog(null)} onDone={changed} onStale={() => void mutate()} />
                            <CancelOrderModal order={order} open={dialog === 'cancel'} onClose={() => setDialog(null)} onDone={changed} onStale={() => void mutate()} />
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
