'use client';

/**
 * One payment batch (Inflect Business P21.4). The header offers one next
 * step, submit, approve, release and then the file, and only where the
 * server says this person may take it (`can`); anything else is in the menu
 * beside it, and a line under it says who the batch waits for. Every step
 * names the version on screen. A step refused because the batch moved, or
 * one whose answer never came, reads the batch again and leaves the next act
 * to the person: nothing is sent twice on a guess.
 */
import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { EntityDetailLayout, type EntityDetailTab } from '@/components/layout/EntityDetailLayout';
import { ActionCluster, type ActionClusterAction, type ActionClusterOverflowItem } from '@/components/ui/ActionCluster';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { accountTailText, batchNextStep, fileClosed, PAYMENT_BATCH_STATUS_VARIANT, paymentBatchPath, paymentNoticesPath, type PaymentBatchAnswer, type PaymentBatchWire } from '@/lib/erp/payment-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId, useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { BatchFormModal } from '../BatchFormModal';
import { ApproveBatchModal } from './ApproveBatchModal';
import { CancelBatchModal } from './CancelBatchModal';
import { HistoryPanel } from './HistoryPanel';
import { LineSheet, type LineStep } from './LineSheet';
import { LinesPanel } from './LinesPanel';
import { NoticeModal } from './NoticeModal';
import { ReleaseBatchModal } from './ReleaseBatchModal';
import { ReturnBatchModal } from './ReturnBatchModal';
import { SentPanel } from './SentPanel';
import { SettlementModal } from './SettlementModal';
import type { StaleReason } from './StepDialog';
import { SubmitBatchModal } from './SubmitBatchModal';

type TabKey = 'lines' | 'history' | 'sent';
type BatchStep = 'edit' | 'submit' | 'approve' | 'return' | 'release' | 'cancel';

export function PaymentBatchClient({ initial, prepare, payroll }: { initial: PaymentBatchWire; prepare: boolean; payroll: boolean }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const router = useRouter();
    const href = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<PaymentBatchWire>(paymentBatchPath(initial.id), { fallbackData: initial });
    const { mutate } = read;
    const batch = read.data ?? initial;
    const [tab, setTab] = useState<TabKey>('lines');
    const [step, setStep] = useState<BatchStep | null>(null);
    const [lineId, setLineId] = useState<string | null>(null);
    const [lineStep, setLineStep] = useState<LineStep | null>(null);
    const [lineSaid, setLineSaid] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ variant: 'info' | 'warning' | 'error' | 'success'; text: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const line = batch.lines?.find((l) => l.id === lineId) ?? null;
    const lineNotices = useTenantSWR<unknown>(line && batch.status === 'RELEASED' ? paymentNoticesPath(line.id) : null);

    const openLine = useCallback((id: string) => {
        setLineSaid(null);
        setLineId(id);
    }, []);

    /** What a step answered is on screen at once, and read again behind it. */
    function done(said: string, next?: PaymentBatchWire) {
        setStep(null);
        setNotice({ variant: 'success', text: said });
        void (next ? mutate(next, { revalidate: true }) : mutate());
    }
    function stale(why: StaleReason) {
        setStep(null);
        setLineStep(null);
        const text = t(`erp.payments.step.stale.${why}`);
        if (lineId) setLineSaid(text);
        else setNotice({ variant: 'warning', text });
        void mutate();
        void lineNotices.mutate();
    }
    function lineDone(said: string) {
        setLineStep(null);
        setLineSaid(said);
        void mutate();
        void lineNotices.mutate();
    }

    async function refresh() {
        setBusy(true);
        setNotice(null);
        const result = await erpSend<PaymentBatchAnswer & { asked: boolean }>(apiUrl(`${paymentBatchPath(batch.id)}/refresh`), {}, t('erp.payments.refresh.failed'));
        setBusy(false);
        if (result.ok) done(t(result.body.asked ? 'erp.payments.refresh.asked' : 'erp.payments.refresh.nothing'), result.body.batch);
        else setNotice({ variant: 'error', text: result.message });
    }

    /** Fetched, not opened as a link, so a refusal is read here rather than saved as a file. */
    async function download() {
        setBusy(true);
        setNotice(null);
        try {
            const res = await fetch(apiUrl(`${paymentBatchPath(batch.id)}/file`));
            if (!res.ok) {
                setNotice({ variant: 'error', text: apiErrorMessage(await res.json().catch(() => null), t('erp.payments.fileFailed')) });
                // The file may just have been closed by an answer: show where the payments stand.
                void mutate();
                return;
            }
            const url = URL.createObjectURL(await res.blob());
            const a = document.createElement('a');
            a.href = url;
            a.download = res.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/i)?.[1] ?? `payment-batch-${batch.batchNumber}.xml`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            setNotice({ variant: 'info', text: t('erp.payments.fileSaved') });
        } catch {
            setNotice({ variant: 'error', text: t('erp.payments.fileFailed') });
        } finally {
            setBusy(false);
        }
    }

    const act = (key: BatchStep, extra: Partial<ActionClusterOverflowItem> = {}): ActionClusterOverflowItem => ({
        label: t(`erp.payments.step.${key}`),
        id: `erp-payment-${key}`,
        onClick: () => {
            setNotice(null);
            setStep(key);
        },
        ...extra,
    });
    const fileAction: ActionClusterAction = { label: t('erp.payments.file'), id: 'erp-payment-file', onClick: () => void download(), disabled: busy };
    // What the provider has not answered for yet; a file has nobody to ask.
    const mayAsk = batch.can.refresh && (batch.lines ?? []).some((l) => ['DISPATCHED', 'UNKNOWN', 'ACCEPTED'].includes(l.state));
    const refreshAction: ActionClusterAction = { label: t('erp.payments.refresh.label'), id: 'erp-payment-refresh', onClick: () => void refresh(), disabled: busy };

    // One next step. An approval that ran out is renewed by preparing the batch again.
    const primary: ActionClusterAction | undefined = batch.can.submit
        ? act('submit')
        : batch.can.approve
          ? act('approve')
          : batch.can.release
            ? act('release')
            : batch.can.export
              ? fileAction
              : mayAsk
                ? refreshAction
                : batch.approvalExpired && batch.can.edit
                  ? act('edit')
                  : undefined;
    const overflow: ActionClusterOverflowItem[] = [
        ...(batch.can.edit && primary?.id !== 'erp-payment-edit' ? [act('edit')] : []),
        ...(batch.can.return ? [act('return')] : []),
        ...(batch.can.cancel ? [act('cancel', { tone: 'destructive' })] : []),
    ];

    const title = t('erp.payments.batchTitle', { number: String(batch.batchNumber) });
    const next = batchNextStep(batch, viewerId);
    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.payments.colStatus'), value: t(`erp.payments.status.${batch.status}`), variant: PAYMENT_BATCH_STATUS_VARIANT[batch.status], id: 'erp-payment-batch-status' },
        { label: t('erp.payments.colTotal'), value: <span className="tabular-nums">{batch.total === null ? t('erp.paymentMaster.amounts.withheld') : bankAmountText(batch.total, batch.currency, locale)}</span> },
        { label: t('erp.payments.colDay'), value: formatDate(batch.executionDay) },
        // A long account name wraps: the strip keeps a value on one line, which a phone cuts off.
        { label: t('erp.payments.colAccount'), value: <span className="whitespace-normal">{[batch.bankAccount.label, accountTailText(batch.bankAccount.tail)].filter(Boolean).join(' · ') || '—'}</span> },
        { label: t('erp.payments.colKind'), value: t(`erp.payments.kind.${batch.kind}`) },
    ];
    const tabs: EntityDetailTab<TabKey>[] = [
        { key: 'lines', label: t('erp.payments.batch.tabLines'), count: batch.lineCount },
        { key: 'history', label: t('erp.payments.batch.tabHistory') },
        ...(batch.dispatch ? [{ key: 'sent' as const, label: t('erp.payments.batch.tabSent') }] : []),
    ];
    const close = () => setStep(null);

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.payments.title'), href: href(`/erp/payments?book=${batch.bookId}`) }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={primary || overflow.length > 0 ? <ActionCluster primary={primary} overflow={overflow} /> : undefined}
            tabs={tabs}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {notice && (
                    <InlineNotice variant={notice.variant} id="erp-payment-batch-notice">
                        {notice.text}
                    </InlineNotice>
                )}
                {read.error && (
                    <InlineNotice variant="error" id="erp-payment-batch-error">
                        {t('erp.payments.batch.loadFailed')}
                    </InlineNotice>
                )}
                {next && (
                    <InlineNotice variant={next === 'returned' || next === 'expired' ? 'warning' : 'info'} id="erp-payment-batch-next">
                        {t(`erp.payments.next.${next}`)}
                    </InlineNotice>
                )}
                {tab === 'lines' && <LinesPanel batch={batch} onOpen={openLine} />}
                {tab === 'history' && <HistoryPanel batch={batch} />}
                {tab === 'sent' && batch.dispatch && <SentPanel dispatch={batch.dispatch} canExport={batch.can.export} closed={fileClosed(batch)} />}
            </div>

            {line && !lineStep && <LineSheet batch={batch} line={line} prepare={prepare} said={lineSaid} onStep={setLineStep} onClose={() => setLineId(null)} />}
            {line && lineStep === 'notice' && (
                <NoticeModal
                    line={line}
                    onClose={() => setLineStep(null)}
                    onDone={(outcome) => lineDone(t(`erp.payments.noticeAnswer.${outcome}` as 'erp.payments.noticeAnswer.APPLIED'))}
                    onStale={stale}
                />
            )}
            {line && lineStep === 'settle' && (
                <SettlementModal bookId={batch.bookId} currency={batch.currency} line={line} onClose={() => setLineStep(null)} onDone={() => lineDone(t('erp.payments.settle.done'))} onStale={stale} />
            )}
            {line && lineStep === 'again' && (
                <BatchFormModal
                    bookId={batch.bookId}
                    payroll={payroll}
                    start={{ mode: 'again', batch, line }}
                    onClose={() => setLineStep(null)}
                    onSaved={(made) => router.push(href(`/erp/payments/${made.id}`))}
                />
            )}

            {step === 'edit' && (
                <BatchFormModal bookId={batch.bookId} payroll={payroll} start={{ mode: 'edit', batch }} onClose={close} onSaved={(made) => done(t('erp.payments.said.edited'), made)} onStale={stale} />
            )}
            {step === 'submit' && <SubmitBatchModal batch={batch} onClose={close} onDone={(b) => done(t('erp.payments.said.submitted'), b)} onStale={stale} />}
            {step === 'approve' && (
                <ApproveBatchModal
                    batch={batch}
                    onClose={close}
                    onDone={(b) => done(t(b.status === 'APPROVED' ? 'erp.payments.said.approved' : 'erp.payments.said.approvedMore'), b)}
                    onStale={stale}
                />
            )}
            {step === 'return' && <ReturnBatchModal batch={batch} onClose={close} onDone={(b) => done(t('erp.payments.said.returned'), b)} onStale={stale} />}
            {step === 'release' && (
                <ReleaseBatchModal
                    batch={batch}
                    onClose={close}
                    onDone={(b) => {
                        setTab('sent');
                        done(t(b.dispatch?.channel === 'BANK_FILE' ? 'erp.payments.said.releasedFile' : 'erp.payments.said.releasedProvider'), b);
                    }}
                    onStale={stale}
                />
            )}
            {step === 'cancel' && <CancelBatchModal batch={batch} onClose={close} onDone={(b) => done(t('erp.payments.said.cancelled'), b)} onStale={stale} />}
        </EntityDetailLayout>
    );
}
