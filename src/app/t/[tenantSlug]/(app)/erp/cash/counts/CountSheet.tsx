'use client';

/**
 * One cash count in full (Inflect Business P21): the books beside the box,
 * the difference, every note and coin, and who counted and reviewed it. The
 * review is offered where the server offers it: an exact count to the person
 * who counted, a difference only to a third person.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { ERP_CASH_VARIANCE_CODES } from '@/lib/erp/cash';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { CASH_COUNT_STATUS_VARIANT, cashCountPath, isBelowZero, type CashBoxWire, type CashCountRow, type CashReviewStep } from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import { CashField } from '../cash-parts';
import { ReviewCountModal } from './ReviewCountModal';

export function CountSheet({
    countId,
    boxes,
    nameOf,
    onClose,
    onChanged,
}: {
    countId: string;
    boxes: CashBoxWire[];
    nameOf: (userId: string | null) => string;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<CashCountRow>(cashCountPath(countId));
    const count = read.data ?? null;
    const [step, setStep] = useState<CashReviewStep | null>(null);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning'; text: string } | null>(null);

    function done(taken: CashReviewStep, next: CashCountRow) {
        setStep(null);
        setNotice({ variant: 'success', text: t(`erp.cash.counts.step.${taken}.done`) });
        void read.mutate(next, { revalidate: false });
        onChanged();
    }
    function stale() {
        setStep(null);
        setNotice({ variant: 'warning', text: t('erp.cash.common.stale') });
        void read.mutate();
        onChanged();
    }

    const money = (text: string) => bankAmountText(text, count?.currency ?? 'EUR', locale);
    const box = boxes.find((b) => b.id === count?.cashBoxId) ?? null;
    /** Why a waiting count is not this person's to review. */
    const waitingOn = !count || count.status !== 'COUNTED' || count.can.review ? null : box?.custodianUserId === viewerId ? 'keeper' : count.viewerKeptIt ? 'kept' : count.countedByUserId === viewerId ? 'counter' : 'other';
    const title = t('erp.cash.counts.sheetTitle');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={count ? `${count.cashBoxLabel} · ${formatDate(count.day)}` : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-cash-count">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="erp-cash-count-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {read.error && !count && (
                        <InlineNotice variant="error" id="erp-cash-count-failed">
                            {t('erp.cash.counts.countFailed')}
                        </InlineNotice>
                    )}
                    {!count && !read.error && <p className="text-sm text-content-muted">{t('erp.cash.common.loading')}</p>}
                    {count && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={CASH_COUNT_STATUS_VARIANT[count.status]}>{t(`erp.cash.counts.status.${count.status}`)}</StatusBadge>
                                    <span className="text-sm text-content-muted">{t('erp.cash.counts.countedBy', { name: nameOf(count.countedByUserId), day: formatDate(count.createdAt) })}</span>
                                </div>
                                {count.can.review && (
                                    <div className="flex flex-wrap gap-compact" id="erp-cash-count-actions">
                                        <Button variant="secondary" onClick={() => setStep('accept')} id="erp-cash-count-accept">
                                            {t(count.hasVariance ? 'erp.cash.counts.step.accept.offerDifference' : 'erp.cash.counts.step.accept.offer')}
                                        </Button>
                                        <Button variant="secondary" onClick={() => setStep('recount')} id="erp-cash-count-recount">
                                            {t('erp.cash.counts.step.recount.offer')}
                                        </Button>
                                    </div>
                                )}
                                {waitingOn && (
                                    <p className="text-sm text-content-muted" id="erp-cash-count-waiting">
                                        {t(`erp.cash.counts.waitingOn.${waitingOn}`)}
                                    </p>
                                )}
                            </div>
                            <div className="grid grid-cols-1 gap-default sm:grid-cols-3">
                                <KPIStat size="sm" label={t('erp.cash.counts.expected')} value={money(count.expected)} description={t('erp.cash.counts.expectedDesc')} data-testid="erp-cash-count-expected" />
                                <KPIStat size="sm" label={t('erp.cash.counts.counted')} value={money(count.counted)} description={t('erp.cash.counts.countedDesc')} data-testid="erp-cash-count-counted" />
                                <KPIStat
                                    size="sm"
                                    label={t('erp.cash.counts.variance')}
                                    value={money(count.variance)}
                                    tone={count.hasVariance ? 'attention' : undefined}
                                    description={t(!count.hasVariance ? 'erp.cash.counts.exact' : isBelowZero(count.variance) ? 'erp.cash.counts.missing' : 'erp.cash.counts.over')}
                                    data-testid="erp-cash-count-variance"
                                />
                            </div>
                            <section className="space-y-default">
                                <Heading level={3}>{t('erp.cash.counts.denominations')}</Heading>
                                <ul className="grid grid-cols-1 gap-x-section gap-y-tight text-sm tabular-nums sm:grid-cols-2" id="erp-cash-count-denominations">
                                    {count.denominations.map((d) => (
                                        <li key={d.value} className="flex justify-between gap-default">
                                            <span className="text-content-default">{money(d.value)}</span>
                                            <span className="text-content-muted">× {d.pieces}</span>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                            <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                                <CashField label={t('erp.cash.common.box')}>
                                    <Link href={tenantHref(`/erp/cash/boxes?book=${count.bookId}&cashBox=${count.cashBoxId}`)} prefetch={false} className="text-content-emphasis underline">
                                        {count.cashBoxLabel}
                                    </Link>
                                </CashField>
                                {count.note && (
                                    <CashField label={t('erp.cash.counts.note')}>
                                        <span className="whitespace-pre-line">{count.note}</span>
                                    </CashField>
                                )}
                                {count.reviewedAt && (
                                    <CashField label={t('erp.cash.counts.review')}>
                                        {t(count.status === 'RECOUNT' ? 'erp.cash.counts.recountBy' : 'erp.cash.counts.acceptedBy', { name: nameOf(count.reviewedByUserId), day: formatDate(count.reviewedAt) })}
                                    </CashField>
                                )}
                                {count.varianceCode && (
                                    <CashField label={t('erp.cash.counts.varianceReason')}>
                                        {t(`erp.cash.counts.varianceCode.${count.varianceCode as (typeof ERP_CASH_VARIANCE_CODES)[number]}`)}
                                        {count.varianceAccountCode && <span className="block text-content-muted">{t('erp.cash.counts.bookedTo', { account: count.varianceAccountCode })}</span>}
                                    </CashField>
                                )}
                                {count.journalId && (
                                    <CashField label={t('erp.cash.common.journal')}>
                                        <Link href={tenantHref(`/erp/journals/${count.journalId}`)} prefetch={false} className="text-content-emphasis underline">
                                            {t('erp.cash.common.openJournal')}
                                        </Link>
                                    </CashField>
                                )}
                            </dl>
                            {step && (
                                <ReviewCountModal
                                    key={step}
                                    step={step}
                                    count={count}
                                    drawerAccountIds={boxes.filter((b) => b.status === 'ACTIVE').map((b) => b.ledgerAccountId)}
                                    onClose={() => setStep(null)}
                                    onDone={done}
                                    onStale={stale}
                                />
                            )}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
