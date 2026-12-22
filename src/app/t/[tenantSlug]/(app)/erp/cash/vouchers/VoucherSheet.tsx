'use client';

/**
 * One cash voucher in full (Inflect Business P21): the money, the day, both
 * sides of the entry, the reason and who prepared and decided it. A waiting
 * voucher shows what approving would leave in the box. Approve and reject are
 * offered only where the server says so, never to the person who prepared it.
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
import { CASH_VOUCHER_STATUS_VARIANT, cashAccountName, cashVoucherPath, type CashVoucherWire } from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import { CashField } from '../cash-parts';
import { VoucherDecisionModal, type CashVoucherStep } from './VoucherDecisionModal';

export function VoucherSheet({
    voucherId,
    nameOf,
    onClose,
    onChanged,
}: {
    voucherId: string;
    nameOf: (userId: string | null) => string;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<CashVoucherWire>(cashVoucherPath(voucherId));
    const voucher = read.data ?? null;
    const [step, setStep] = useState<CashVoucherStep | null>(null);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning'; text: string } | null>(null);

    function done(taken: CashVoucherStep, next: CashVoucherWire) {
        setStep(null);
        setNotice({ variant: 'success', text: t(`erp.cash.vouchers.step.${taken}.done`) });
        void read.mutate({ ...next, drawer: null }, { revalidate: false });
        onChanged();
    }
    function stale() {
        setStep(null);
        setNotice({ variant: 'warning', text: t('erp.cash.common.stale') });
        void read.mutate();
        onChanged();
    }

    const money = (text: string) => bankAmountText(text, voucher?.currency ?? 'EUR', locale);
    const title = voucher ? t('erp.cash.vouchers.sheetTitle', { number: voucher.number }) : t('erp.cash.vouchers.resourceSingular');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={voucher ? `${t(`erp.cash.vouchers.kindOf.${voucher.kind}`)} · ${money(voucher.amount)} · ${formatDate(voucher.day)}` : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-cash-voucher">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="erp-cash-voucher-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {read.error && !voucher && (
                        <InlineNotice variant="error" id="erp-cash-voucher-failed">
                            {t('erp.cash.vouchers.voucherFailed')}
                        </InlineNotice>
                    )}
                    {!voucher && !read.error && <p className="text-sm text-content-muted">{t('erp.cash.common.loading')}</p>}
                    {voucher && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={CASH_VOUCHER_STATUS_VARIANT[voucher.status]}>{t(`erp.cash.vouchers.status.${voucher.status}`)}</StatusBadge>
                                    <span className="text-sm text-content-muted">
                                        {t('erp.cash.vouchers.preparedBy', { name: nameOf(voucher.createdByUserId), day: formatDate(voucher.createdAt) })}
                                    </span>
                                </div>
                                {voucher.can.decide && (
                                    <div className="flex flex-wrap gap-compact" id="erp-cash-voucher-actions">
                                        <Button variant="secondary" onClick={() => setStep('approve')} id="erp-cash-voucher-approve">
                                            {t('erp.cash.vouchers.step.approve.offer')}
                                        </Button>
                                        <Button variant="secondary" onClick={() => setStep('reject')} id="erp-cash-voucher-reject">
                                            {t('erp.cash.vouchers.step.reject.offer')}
                                        </Button>
                                    </div>
                                )}
                                {voucher.status === 'PROPOSED' && !voucher.can.decide && (
                                    <p className="text-sm text-content-muted" id="erp-cash-voucher-waiting">
                                        {t(voucher.createdByUserId === viewerId ? 'erp.cash.vouchers.ownVoucher' : 'erp.cash.vouchers.otherDecides')}
                                    </p>
                                )}
                                {voucher.drawer && (
                                    <InlineNotice variant={voucher.drawer.short ? 'warning' : 'info'} id="erp-cash-voucher-drawer">
                                        {t('erp.cash.vouchers.drawer', { held: money(voucher.drawer.heldOnDay), after: money(voucher.drawer.afterwards), day: formatDate(voucher.day) })}
                                        {voucher.drawer.short && ` ${t('erp.cash.vouchers.drawerShort')}`}
                                    </InlineNotice>
                                )}
                            </div>
                            <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                                <CashField label={t('erp.cash.vouchers.amount')}>
                                    <span className="tabular-nums text-content-emphasis">{money(voucher.amount)}</span>
                                </CashField>
                                <CashField label={t('erp.cash.common.box')}>
                                    <Link href={tenantHref(`/erp/cash/boxes?book=${voucher.bookId}&cashBox=${voucher.cashBoxId}`)} prefetch={false} className="text-content-emphasis underline">
                                        {voucher.cashBoxLabel}
                                    </Link>
                                </CashField>
                                <CashField label={t(`erp.cash.vouchers.counterAccount.${voucher.kind}`)}>
                                    {cashAccountName(voucher.counterAccountCode, voucher.counterAccountLabel)}
                                </CashField>
                                <CashField label={t('erp.cash.vouchers.memo')}>
                                    <span className="whitespace-pre-line">{voucher.memo}</span>
                                </CashField>
                                <CashField label={t('erp.cash.vouchers.documentRef')}>{voucher.documentRef ?? '—'}</CashField>
                                <CashField label={t('erp.cash.vouchers.fiscalReceipt')}>
                                    {voucher.fiscalReceipt.typedReference ?? '—'}
                                    <span className="block text-content-muted">{t('erp.cash.vouchers.notFiscal')}</span>
                                </CashField>
                                {voucher.decidedAt && (
                                    <CashField label={t('erp.cash.vouchers.decision')}>
                                        {voucher.status === 'REJECTED'
                                            ? t('erp.cash.vouchers.rejectedBy', {
                                                  name: nameOf(voucher.decidedByUserId),
                                                  day: formatDate(voucher.decidedAt),
                                                  reason: voucher.rejectCode ? t(`erp.cash.vouchers.rejectCode.${voucher.rejectCode}`) : '—',
                                              })
                                            : t('erp.cash.vouchers.approvedBy', { name: nameOf(voucher.decidedByUserId), day: formatDate(voucher.decidedAt) })}
                                    </CashField>
                                )}
                                {voucher.journalId && (
                                    <CashField label={t('erp.cash.common.journal')}>
                                        <Link href={tenantHref(`/erp/journals/${voucher.journalId}`)} prefetch={false} className="text-content-emphasis underline">
                                            {t('erp.cash.common.openJournal')}
                                        </Link>
                                    </CashField>
                                )}
                            </dl>
                            {voucher.status === 'APPROVED' && (
                                <p className="text-sm text-content-muted" id="erp-cash-voucher-opposite">
                                    {t('erp.cash.vouchers.recordOpposite')}
                                </p>
                            )}
                            {step && <VoucherDecisionModal key={step} step={step} voucher={voucher} onClose={() => setStep(null)} onDone={done} onStale={stale} />}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
