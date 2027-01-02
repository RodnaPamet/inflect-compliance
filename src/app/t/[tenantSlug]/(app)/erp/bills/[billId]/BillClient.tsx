'use client';

/**
 * One supplier bill. Above, the file it came as; below, what it waits for: a
 * check and an approval by somebody who did not upload it, then the posting,
 * and for a supplier abroad the protocol under чл. 117. Every step names the
 * version on screen, so a bill changed meanwhile is read again, never
 * changed blind. Nothing is deleted.
 */
import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { BookCheck, Coins, X } from 'lucide-react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { BILL_STATUS_VARIANT, type BillAccounts, type BillCan, type BillStatus, type BillTaxToCost, type BillWire } from '@/lib/erp/bills-ui';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';
import { BillFacts } from './BillFacts';
import { BillFilePanel } from './BillFilePanel';
import { BillProtocolSection } from './BillProtocolSection';
import { BillReviewForm } from './BillReviewForm';
import { BillTaxNotice } from './BillTaxNotice';
import { IssueProtocolModal } from './IssueProtocolModal';
import { MoveTaxModal } from './MoveTaxModal';
import { PostBillModal } from './PostBillModal';
import { RejectBillModal } from './RejectBillModal';

export function BillClient({ bill, can, taxToCost, accounts, today }: {
    bill: BillWire;
    can: BillCan;
    taxToCost: BillTaxToCost;
    accounts: BillAccounts;
    today: string;
}) {
    const t = useErpT();
    const locale = useLocale();
    const router = useRouter();
    const href = useTenantHref();
    const toast = useToast();
    const [step, setStep] = useState<'reject' | 'post' | 'moveTax' | 'protocol' | null>(null);

    const done = useCallback(
        (sentence: string) => {
            setStep(null);
            toast.success(t(sentence));
            router.refresh();
        },
        [router, t, toast],
    );
    const stale = useCallback(() => {
        toast.error(t('erp.bills.refusal.ERP_STALE_VERSION'));
        setStep(null);
        router.refresh();
    }, [router, t, toast]);

    const title = bill.billNumber ? t('erp.bills.detail.title', { number: bill.billNumber }) : t('erp.bills.detail.titleUnread');
    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('erp.bills.col.status'),
            value: t(`erp.bills.status.${bill.status}`),
            variant: BILL_STATUS_VARIANT[bill.status as BillStatus],
            id: 'erp-bill-status',
        },
        { label: t('erp.bills.col.supplier'), value: bill.supplier?.legalName ?? '—' },
    ];
    if (bill.dueDay) meta.push({ label: t('erp.bills.col.due'), value: formatDate(bill.dueDay) });
    if (bill.grossMinor !== null && bill.currency) {
        meta.push({ label: t('erp.bills.col.total'), value: salesMoneyText(bill.grossMinor, bill.currency, locale), id: 'erp-bill-total' });
    }

    const actions =
        can.reject || can.post || can.moveTax ? (
            <div className="flex flex-wrap gap-compact">
                {can.reject && (
                    <Button variant="secondary" icon={<X />} onClick={() => setStep('reject')} id="erp-bill-reject">
                        {t('erp.bills.reject.action')}
                    </Button>
                )}
                {can.post && (
                    <Button variant="secondary" icon={<BookCheck />} onClick={() => setStep('post')} id="erp-bill-post">
                        {t('erp.bills.post.action')}
                    </Button>
                )}
                {can.moveTax && (
                    <Button variant="secondary" icon={<Coins />} onClick={() => setStep('moveTax')} id="erp-bill-move-tax">
                        {t('erp.bills.moveTax.action')}
                    </Button>
                )}
            </div>
        ) : undefined;

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.bills.title'), href: href(`/erp/bills?book=${bill.bookId}`) }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={actions}
        >
            <div className="space-y-section">
                <BillFilePanel bill={bill} />
                <BillTaxNotice tax={taxToCost} />
                {bill.status === 'CAPTURED' && !can.approve && (
                    <InlineNotice variant="info" id="erp-bill-waits">
                        {t(can.ownUpload ? 'erp.bills.detail.ownUpload' : 'erp.bills.detail.waitsForApprover')}
                    </InlineNotice>
                )}
                {can.approve && <BillReviewForm bill={bill} accounts={accounts.expense} onDone={() => done('erp.bills.review.done')} onStale={stale} />}
                {bill.status !== 'CAPTURED' && <BillFacts bill={bill} taxToCost={taxToCost} canPost={can.post} />}
                {bill.status === 'APPROVED' && (bill.needsProtocol || bill.protocol) && (
                    <BillProtocolSection bill={bill} canIssue={can.protocol} onIssue={() => setStep('protocol')} onChanged={() => router.refresh()} />
                )}
            </div>

            {step === 'reject' && <RejectBillModal bill={bill} onClose={() => setStep(null)} onDone={() => done('erp.bills.reject.done')} onStale={stale} />}
            {step === 'post' && (
                <PostBillModal bill={bill} accounts={accounts} onClose={() => setStep(null)} onDone={() => done('erp.bills.post.done')} onStale={stale} />
            )}
            {step === 'moveTax' && taxToCost.state === 'READY' && (
                <MoveTaxModal
                    billId={bill.id}
                    tax={taxToCost}
                    accounts={accounts.expense}
                    onClose={() => setStep(null)}
                    onDone={() => done('erp.bills.moveTax.done')}
                    onStale={stale}
                />
            )}
            {step === 'protocol' && (
                <IssueProtocolModal
                    bill={bill}
                    today={today}
                    onClose={() => setStep(null)}
                    onDone={() => done('erp.bills.protocol.done')}
                />
            )}
        </EntityDetailLayout>
    );
}
