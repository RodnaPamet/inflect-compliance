'use client';

/**
 * One confirmed order as the warehouse reads it (Inflect Business P10.3b):
 * the customer's name, the references it is delivered against, what was
 * ordered (quantities and units, never a price), its deliveries and returns
 * as the stock system reported them, the deliveries still waiting for a note
 * and the notes issued. A note is issued for one delivery, once: the dialog
 * previews it as a DRAFT first, and the server refuses a second note for the
 * same delivery. Nothing here changes the order or writes to the stock
 * system.
 */
import { useState } from 'react';
import { FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useToast } from '@/components/ui/hooks';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import type { CrmFulfilmentOrderDetail } from '@/app-layer/usecases/crm/delivery-notes';
import { fulfilmentOrderPath, type Wire } from '@/lib/crm/delivery-note/screens';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmT } from '../_shared/use-crm-ui';
import { DeliveryNotesList } from '../orders/DeliveryNotesList';
import { FulfilmentPanel } from '../orders/FulfilmentPanel';
import { ORDER_STATUS_VARIANT } from '../orders/order-ui';
import { IssueDeliveryNoteModal, type IssuableDelivery } from './IssueDeliveryNoteModal';

export type FulfilmentOrderDetailWire = Wire<CrmFulfilmentOrderDetail>;

/** Fulfilment is offered neither the stock check nor the refresh: both are the seller's. */
const NO_STOCK_READS = { checkStock: false, refreshStock: false } as const;

export function FulfilmentOrderSheet({
    orderId,
    onClose,
    onChanged,
}: {
    orderId: string;
    onClose: () => void;
    /** A note was issued: the list reads again. */
    onChanged: () => void;
}) {
    const t = useCrmT();
    const toast = useToast();
    const { data, error, mutate } = useTenantSWR<FulfilmentOrderDetailWire>(fulfilmentOrderPath(orderId));
    const [issuing, setIssuing] = useState<IssuableDelivery | null>(null);
    const title = data?.order.orderReference ?? t('crm.fulfilment.loading');

    const waiting: IssuableDelivery[] = data
        ? data.issuableMovementIds.flatMap((id) => {
              const m = data.fulfilment.movements.find((mv) => mv.id === id);
              return m ? [{ id: m.id, deliveryReference: m.deliveryReference, occurredAt: m.occurredAt }] : [];
          })
        : [];

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={data ? data.order.buyerName : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-fulfilment-sheet">
                    {error && !data ? (
                        <InlineNotice variant="error" id="crm-fulfilment-sheet-error">
                            {t('crm.common.loadFailed')}
                        </InlineNotice>
                    ) : !data ? (
                        <p className="text-sm text-content-muted">{t('crm.fulfilment.loading')}</p>
                    ) : (
                        <>
                            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]" id="crm-fulfilment-order">
                                <dt className="text-content-muted">{t('crm.orders.colStatus')}</dt>
                                <dd>
                                    <StatusBadge variant={ORDER_STATUS_VARIANT[data.order.status]} size="sm">
                                        {t(`crm.orders.status.${data.order.status}`)}
                                    </StatusBadge>
                                </dd>
                                <dt className="text-content-muted">{t('crm.orders.colCustomerReference')}</dt>
                                <dd className="text-content-default">{data.order.customerReference ?? '—'}</dd>
                                <dt className="text-content-muted">{t('crm.fulfilment.colShopReference')}</dt>
                                <dd className="text-content-default">{data.order.shopReference ?? '—'}</dd>
                                <dt className="text-content-muted">{t('crm.orders.colConfirmed')}</dt>
                                <dd className="text-content-default">{data.order.confirmedAt ? formatDateTime(data.order.confirmedAt) : '—'}</dd>
                            </dl>

                            <section aria-labelledby="crm-fulfilment-lines-title" className="space-y-default">
                                <Heading level={3} id="crm-fulfilment-lines-title">
                                    {t('crm.fulfilment.linesTitle')}
                                </Heading>
                                <ol className="space-y-compact" id="crm-fulfilment-lines">
                                    {data.lines.map((l) => (
                                        <ShadedRow as="li" key={l.position} className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                                            <span className="min-w-0 text-content-default">{l.lineLabel}</span>
                                            <span className="whitespace-nowrap tabular-nums text-content-default">
                                                {t('crm.orders.lines.quantity', { quantity: l.quantity, unit: l.unitLabel })}
                                            </span>
                                        </ShadedRow>
                                    ))}
                                </ol>
                            </section>

                            <FulfilmentPanel
                                detail={{ order: data.order, lines: data.lines, fulfilment: data.fulfilment, can: NO_STOCK_READS }}
                                onRead={() => void mutate()}
                            />

                            <section aria-labelledby="crm-fulfilment-waiting-title" className="space-y-default">
                                <div className="space-y-tight">
                                    <Heading level={3} id="crm-fulfilment-waiting-title">
                                        {t('crm.fulfilment.waiting.title')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('crm.fulfilment.waiting.intro')}</p>
                                </div>
                                {waiting.length > 0 && data.templates.length === 0 && (
                                    <InlineNotice variant="warning" id="crm-fulfilment-no-template" title={t('crm.fulfilment.waiting.noTemplate')}>
                                        {t('crm.fulfilment.waiting.noTemplateHint')}
                                    </InlineNotice>
                                )}
                                {waiting.length === 0 ? (
                                    <p className="text-sm text-content-muted" id="crm-fulfilment-waiting-none">
                                        {t('crm.fulfilment.waiting.noneHint')}
                                    </p>
                                ) : (
                                    <ol className="space-y-compact" id="crm-fulfilment-waiting">
                                        {waiting.map((d) => (
                                            <ShadedRow as="li" key={d.id} className="flex flex-wrap items-center justify-between gap-compact text-sm" id={`crm-fulfilment-waiting-${d.id}`}>
                                                <span className="min-w-0 text-content-default">
                                                    {d.deliveryReference
                                                        ? t('crm.fulfilment.waiting.deliveryWithReference', { reference: d.deliveryReference, date: formatDate(d.occurredAt) })
                                                        : t('crm.fulfilment.waiting.delivery', { date: formatDate(d.occurredAt) })}
                                                </span>
                                                {data.templates.length > 0 && (
                                                    <Button variant="secondary" size="sm" icon={<FileText />} onClick={() => setIssuing(d)} id={`crm-fulfilment-issue-${d.id}`}>
                                                        {t('crm.fulfilment.waiting.issue')}
                                                    </Button>
                                                )}
                                            </ShadedRow>
                                        ))}
                                    </ol>
                                )}
                            </section>

                            <DeliveryNotesList notes={data.deliveryNotes} idPrefix="crm-fulfilment" />

                            <p className="text-xs text-content-muted">{t('crm.fulfilment.stockWritesHint')}</p>

                            {issuing && (
                                <IssueDeliveryNoteModal
                                    key={issuing.id}
                                    delivery={issuing}
                                    templates={data.templates}
                                    defaultAddress={data.defaultDeliverToAddress}
                                    onClose={() => setIssuing(null)}
                                    onIssued={(reference, replayed) => {
                                        setIssuing(null);
                                        toast.success(
                                            replayed
                                                ? t('crm.fulfilment.issue.replayed', { reference })
                                                : t('crm.fulfilment.issue.issued', { reference }),
                                        );
                                        void mutate();
                                        onChanged();
                                    }}
                                    onStale={() => void mutate()}
                                />
                            )}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
