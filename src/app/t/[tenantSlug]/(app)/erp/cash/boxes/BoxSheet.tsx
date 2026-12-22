'use client';

/**
 * One cash box in full (Inflect Business P21): what the books say it holds,
 * who keeps it, the account its cash is kept in and what still waits on it.
 * Its vouchers and counts open from here. A step is offered only when the
 * server would take it; when it is not, the sheet says what stands in the way.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { CASH_BOX_STATUS_VARIANT, cashAccountName, cashBoxPath, isZeroText, type CashBoxWire } from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import { CashField } from '../cash-parts';
import { BoxStepModal, type CashBoxStep } from './BoxStepModal';

export function BoxSheet({
    cashBoxId,
    mayPrepareIn,
    nameOf,
    onClose,
    onChanged,
}: {
    cashBoxId: string;
    /** Whether this person keeps cash in a book at all; without it no reason is owed. */
    mayPrepareIn: (bookId: string) => boolean;
    nameOf: (userId: string | null) => string;
    onClose: () => void;
    /** The box changed: the list reads itself again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<CashBoxWire>(cashBoxPath(cashBoxId));
    const box = read.data ?? null;
    const [step, setStep] = useState<CashBoxStep | null>(null);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning'; text: string } | null>(null);

    function done(taken: CashBoxStep, next: CashBoxWire) {
        setStep(null);
        setNotice({ variant: 'success', text: t(`erp.cash.boxes.step.${taken}.done`) });
        void read.mutate(next, { revalidate: false });
        onChanged();
    }
    function stale(message: string | null) {
        setStep(null);
        setNotice({ variant: 'warning', text: message ?? t('erp.cash.common.stale') });
        void read.mutate();
        onChanged();
    }

    const active = box?.status === 'ACTIVE';
    const inTheWay =
        box && active && !box.can.close && mayPrepareIn(box.bookId)
            ? [
                  ...(isZeroText(box.balance) ? [] : [t('erp.cash.boxes.notClosed.balance')]),
                  ...(box.vouchersWaiting > 0 ? [t('erp.cash.boxes.notClosed.vouchers')] : []),
                  ...(box.openCountId ? [t('erp.cash.boxes.notClosed.count')] : []),
              ]
            : [];
    const title = box?.label ?? t('erp.cash.boxes.resourceSingular');
    const recordsOf = (page: 'vouchers' | 'counts') => tenantHref(`/erp/cash/${page}?book=${box?.bookId ?? ''}&box=${cashBoxId}`);

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={box ? cashAccountName(box.ledgerAccountCode, box.ledgerAccountLabel) : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-cash-box">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="erp-cash-box-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {read.error && !box && (
                        <InlineNotice variant="error" id="erp-cash-box-failed">
                            {t('erp.cash.boxes.boxFailed')}
                        </InlineNotice>
                    )}
                    {!box && !read.error && <p className="text-sm text-content-muted">{t('erp.cash.common.loading')}</p>}
                    {box && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={CASH_BOX_STATUS_VARIANT[box.status]}>{t(`erp.cash.boxes.status.${box.status}`)}</StatusBadge>
                                    {box.closedAt && (
                                        <span className="text-sm text-content-muted">
                                            {t('erp.cash.boxes.closedBy', { name: nameOf(box.closedByUserId), day: formatDate(box.closedAt) })}
                                        </span>
                                    )}
                                </div>
                                {(box.can.changeCustodian || box.can.close) && (
                                    <div className="flex flex-wrap gap-compact" id="erp-cash-box-actions">
                                        {box.can.changeCustodian && (
                                            <Button variant="secondary" onClick={() => setStep('custodian')} id="erp-cash-box-change-custodian">
                                                {t('erp.cash.boxes.step.custodian.offer')}
                                            </Button>
                                        )}
                                        {box.can.close && (
                                            <Button variant="secondary" onClick={() => setStep('close')} id="erp-cash-box-close">
                                                {t('erp.cash.boxes.step.close.offer')}
                                            </Button>
                                        )}
                                    </div>
                                )}
                                {inTheWay.length > 0 && (
                                    <div className="text-sm text-content-muted" id="erp-cash-box-not-closed">
                                        <p>{t('erp.cash.boxes.notClosed.lead')}</p>
                                        <ul className="list-disc space-y-tight pl-5">
                                            {inTheWay.map((why) => (
                                                <li key={why}>{why}</li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                            </div>
                            <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                                <CashField label={t('erp.cash.boxes.colBalance')}>
                                    <span className="tabular-nums text-content-emphasis" id="erp-cash-box-balance">
                                        {bankAmountText(box.balance, box.currency, locale)}
                                    </span>
                                    <span className="block text-content-muted">{t('erp.cash.boxes.balanceDesc')}</span>
                                </CashField>
                                <CashField label={t('erp.cash.boxes.colCustodian')}>
                                    {nameOf(box.custodianUserId)}
                                    <span className="block text-content-muted">
                                        {t(box.custodianUserId === viewerId ? 'erp.cash.boxes.youKeepIt' : 'erp.cash.boxes.custodianRule')}
                                    </span>
                                </CashField>
                                <CashField label={t('erp.cash.boxes.colAccount')}>
                                    {cashAccountName(box.ledgerAccountCode, box.ledgerAccountLabel)}
                                </CashField>
                                <CashField label={t('erp.cash.boxes.openedOn')}>{formatDate(box.createdAt)}</CashField>
                                <CashField label={t('erp.cash.vouchers.title')}>
                                    <span className="block">
                                        {box.vouchersWaiting > 0 ? t('erp.cash.boxes.vouchersWaiting', { count: box.vouchersWaiting }) : t('erp.cash.boxes.noVouchersWaitingText')}
                                    </span>
                                    <Link href={recordsOf('vouchers')} prefetch={false} className="text-content-emphasis underline" id="erp-cash-box-vouchers">
                                        {t('erp.cash.boxes.openVouchers')}
                                    </Link>
                                </CashField>
                                <CashField label={t('erp.cash.counts.title')}>
                                    <span className="block">{t(box.openCountId ? 'erp.cash.boxes.countWaiting' : 'erp.cash.boxes.noCountWaitingText')}</span>
                                    <Link
                                        href={box.openCountId ? `${recordsOf('counts')}&count=${box.openCountId}` : recordsOf('counts')}
                                        prefetch={false}
                                        className="text-content-emphasis underline"
                                        id="erp-cash-box-counts"
                                    >
                                        {t('erp.cash.boxes.openCounts')}
                                    </Link>
                                </CashField>
                            </dl>
                            {step && <BoxStepModal key={step} step={step} box={box} onClose={() => setStep(null)} onDone={done} onStale={stale} />}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
