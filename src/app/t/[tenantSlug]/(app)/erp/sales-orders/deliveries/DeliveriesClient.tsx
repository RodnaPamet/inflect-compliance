'use client';

/**
 * Deliveries by month (Inflect Business P25.3d2): the orders an e-shop in the
 * alternative regime handed over in a month, by the day each was handed over,
 * with what customers brought back and what never reached them as lists of
 * their own. The three are never taken from one another here, and nothing is
 * filed from this page: it is what somebody preparing the month reads. What
 * was written down after the month ended is named again below the lists.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { buttonVariants } from '@/components/ui/button-variants';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { ApiClientError } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { basisPointsToPercent, decimalText, deliveriesPath, regimeMonths, type DeliveryMonth, type OutletRow } from '../sales-orders-ui';

interface Props {
    /** The outlets a month can be read for. */
    outlets: OutletRow[];
    thisMonth: string;
    initialOutletId: string | null;
    initialMonth: string | null;
    initial: DeliveryMonth | null;
    canManageOutlets: boolean;
}

const LISTS = ['delivered', 'customerReturns', 'undelivered'] as const;
const LATE = [...LISTS, 'returnsUndone', 'dispatches'] as const;

/** Keep the choice in the URL without a navigation, so a reload or a shared link reads the same month. */
function writeChoice(outletId: string, month: string): void {
    const url = new URL(window.location.href);
    url.searchParams.set('outlet', outletId);
    url.searchParams.set('month', month);
    window.history.replaceState(window.history.state, '', url.toString());
}

export function DeliveriesClient({ outlets, thisMonth, initialOutletId, initialMonth, initial, canManageOutlets }: Props) {
    const t = useTranslations('modules');
    const href = useTenantHref();
    const [outletId, setOutletId] = useState(initialOutletId);
    const [month, setMonth] = useState(initialMonth);
    const outlet = outlets.find((o) => o.id === outletId) ?? null;
    const months = outlet ? regimeMonths(outlet, thisMonth) : [];

    const path = outletId && month ? deliveriesPath(outletId, month) : null;
    const asFirst = outletId === initialOutletId && month === initialMonth;
    const read = useTenantSWR<DeliveryMonth>(path, { fallbackData: asFirst && initial ? initial : undefined });
    const tooLarge = read.error instanceof ApiClientError && (read.error.details as { reason?: string } | undefined)?.reason === 'ERP_ATTRIBUTION_TOO_LARGE';

    function choose(nextOutlet: OutletRow, wanted: string | null) {
        const offered = regimeMonths(nextOutlet, thisMonth);
        const next = offered.find((m) => m === wanted) ?? offered[0] ?? null;
        setOutletId(nextOutlet.id);
        setMonth(next);
        if (next) writeChoice(nextOutlet.id, next);
    }

    const outletOptions: ComboboxOption[] = outlets.map((o) => ({ value: o.id, label: `${o.outletRef} · ${o.outletLabel}` }));
    const monthOptions: ComboboxOption[] = months.map((m) => ({ value: m, label: formatMonthYear(`${m}-01`) }));
    const outletsHref = href('/erp/sales-orders/outlets');
    return (
        <DashboardLayout
            header={{ back: { smart: true }, title: t('erp.salesOrders.deliveries.title'), description: t('erp.salesOrders.deliveries.description') }}
        >
            <InlineNotice variant="info" id="erp-deliveries-not-filed">
                {t('erp.salesOrders.deliveries.notFiled')}
            </InlineNotice>
            {outlets.length === 0 ? (
                <EmptyState icon={BoxArchive} title={t('erp.salesOrders.deliveries.emptyTitle')} description={t('erp.salesOrders.deliveries.emptyDesc')}>
                    {canManageOutlets && (
                        <Link href={outletsHref} className={buttonVariants({ variant: 'secondary' })}>
                            {t('erp.salesOrders.outlets.title')}
                        </Link>
                    )}
                </EmptyState>
            ) : (
                <div className="grid grid-cols-1 gap-default md:max-w-2xl md:grid-cols-2">
                    <FormField label={t('erp.salesOrders.field.outlet')}>
                        <Combobox
                            id="erp-deliveries-outlet"
                            options={outletOptions}
                            selected={outletOptions.find((o) => o.value === outletId) ?? null}
                            setSelected={(o) => {
                                const next = outlets.find((x) => x.id === o?.value);
                                if (next) choose(next, month);
                            }}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('erp.salesOrders.deliveries.month')}>
                        <Combobox
                            id="erp-deliveries-month"
                            options={monthOptions}
                            selected={monthOptions.find((o) => o.value === month) ?? null}
                            setSelected={(o) => o && outlet && choose(outlet, o.value)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                </div>
            )}
            {outlet && !month && <InlineNotice variant="info">{t('erp.salesOrders.deliveries.notStarted')}</InlineNotice>}
            {read.error && !read.data && (
                <InlineNotice variant="error" id="erp-deliveries-error">
                    {t(tooLarge ? 'erp.salesOrders.deliveries.tooLarge' : 'erp.salesOrders.loadFailed')}
                </InlineNotice>
            )}
            {path && !read.data && !read.error && <p className="text-sm text-content-muted">{t('erp.salesOrders.deliveries.loading')}</p>}
            {read.data && <MonthRead data={read.data} />}
        </DashboardLayout>
    );
}

function MonthRead({ data }: { data: DeliveryMonth }) {
    const t = useTranslations('modules');
    return (
        <>
            <p className="text-sm text-content-muted" id="erp-deliveries-days">
                {t('erp.salesOrders.deliveries.days', { from: formatDate(data.days.from), to: formatDate(data.days.to), shop: data.outlet.shopId ?? '' })}
            </p>
            {!data.pricesShown && (
                <p className="text-sm text-content-muted" id="erp-deliveries-prices-not-shown">
                    {t('erp.salesOrders.pricesNotShown')}
                </p>
            )}
            {data.awaitingOutcome > 0 && (
                <InlineNotice variant="warning" id="erp-deliveries-awaiting">
                    {t('erp.salesOrders.deliveries.awaiting', { count: data.awaitingOutcome })}
                </InlineNotice>
            )}
            {data.recordedLate.count > 0 && (
                <InlineNotice variant="warning" id="erp-deliveries-late-notice">
                    {t('erp.salesOrders.deliveries.late.notice', { count: data.recordedLate.count, month: formatMonthYear(`${data.month}-01`) })}
                </InlineNotice>
            )}
            {LISTS.map((list) => (
                <section key={list} aria-labelledby={`erp-deliveries-${list}-title`} className="space-y-default" id={`erp-deliveries-${list}`}>
                    <div className="space-y-tight">
                        <Heading level={2} id={`erp-deliveries-${list}-title`}>
                            {t(`erp.salesOrders.deliveries.${list}.title`, { count: data[list].length })}
                        </Heading>
                        <p className="text-sm text-content-muted">{t(`erp.salesOrders.deliveries.${list}.description`)}</p>
                    </div>
                    <MovementRows rows={data[list]} />
                </section>
            ))}
            {data.recordedLate.count > 0 && <RecordedLate data={data} />}
        </>
    );
}

/** What a reading of the month when it ended did not have, and what each list held then. */
function RecordedLate({ data }: { data: DeliveryMonth }) {
    const t = useTranslations('modules');
    const { recordedLate } = data;
    const moved = LISTS.filter((list) => recordedLate.atMonthEnd[list] !== data[list].length);
    return (
        <section aria-labelledby="erp-deliveries-late-title" className="space-y-default" id="erp-deliveries-late">
            <div className="space-y-tight">
                <Heading level={2} id="erp-deliveries-late-title">
                    {t('erp.salesOrders.deliveries.late.title', { count: recordedLate.count })}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.salesOrders.deliveries.late.description')}</p>
                {moved.length > 0 && (
                    <ul className="text-sm tabular-nums text-content-default" id="erp-deliveries-late-effect">
                        {moved.map((list) => (
                            <li key={list}>
                                {t('erp.salesOrders.deliveries.late.effect', {
                                    list: t(`erp.salesOrders.deliveries.late.list.${list}`), then: recordedLate.atMonthEnd[list], now: data[list].length,
                                })}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {LATE.filter((kind) => recordedLate[kind].length > 0).map((kind) => (
                <div key={kind} className="space-y-tight" id={`erp-deliveries-late-${kind}`}>
                    <p className="text-sm font-medium text-content-default">{t(`erp.salesOrders.deliveries.late.kind.${kind}`)}</p>
                    <MovementRows rows={recordedLate[kind]} />
                </div>
            ))}
        </section>
    );
}

function MovementRows({ rows }: { rows: (DeliveryMonth['delivered'][number] & { recordedDay?: string })[] }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const href = useTenantHref();
    if (rows.length === 0) return <p className="text-sm text-content-muted">{t('erp.salesOrders.deliveries.nothing')}</p>;
    return (
        <ol className="space-y-compact">
            {rows.map((m) => (
                <ShadedRow as="li" key={m.movementId} className="space-y-tight text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-compact">
                        <Link href={href(`/erp/sales-orders?order=${m.orderId}`)} className="font-medium text-content-info hover:underline">
                            {m.orderLabel}
                        </Link>
                        <span className="whitespace-nowrap tabular-nums text-content-default">{formatDate(m.day)}</span>
                    </div>
                    <p className="break-words text-xs text-content-muted">
                        {t('erp.salesOrders.deliveries.ordered', { day: formatDate(m.orderedDay), number: m.movementNumber })}
                        {m.customerOrderRef && ` · ${m.customerOrderRef}`}
                        {m.recordedDay && ` · ${t('erp.salesOrders.deliveries.late.recorded', { day: formatDate(m.recordedDay) })}`}
                    </p>
                    <ul className="space-y-tight">
                        {m.lines.map((l) => (
                            <li key={l.lineId} className="flex flex-wrap items-baseline justify-between gap-compact">
                                <span className="min-w-0 break-words text-content-default">
                                    {l.itemSku}
                                    <span className="block text-xs text-content-muted">
                                        {l.unitPrice === null
                                            ? t('erp.salesOrders.deliveries.vatOnly', { rate: decimalText(basisPointsToPercent(l.vatRateBp), locale) })
                                            : t('erp.salesOrders.deliveries.price', {
                                                  price: decimalText(l.unitPrice, locale), currency: m.currency,
                                                  rate: decimalText(basisPointsToPercent(l.vatRateBp), locale),
                                              })}
                                    </span>
                                </span>
                                <span className="tabular-nums text-content-default">
                                    {t('erp.salesOrders.deliveries.ofOrdered', {
                                        quantity: decimalText(l.quantity, locale), ordered: decimalText(l.orderedQuantity, locale), unit: l.unitCode,
                                    })}
                                </span>
                            </li>
                        ))}
                    </ul>
                </ShadedRow>
            ))}
        </ol>
    );
}
