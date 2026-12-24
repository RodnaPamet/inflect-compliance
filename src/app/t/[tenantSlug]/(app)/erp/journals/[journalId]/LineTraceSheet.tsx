'use client';

/**
 * One journal line traced (Inflect Business P15.3b): its account (opening
 * the account's ledger), its amounts, its journal, the source event that
 * carried it and the open item it made. Read through the trace API, so the
 * sheet shows what the API would answer.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { traceErpJournalLine } from '@/app-layer/usecases/erp/ledger-reports';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ERP_JOURNAL_STATUS_VARIANT, ledgerAmountText, type ErpJournalStatusValue, type Wire } from '@/lib/erp/ledger-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { JournalSourcePanel } from './JournalSourcePanel';

export type LineTraceWire = Wire<Awaited<ReturnType<typeof traceErpJournalLine>>>;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-content-muted">{label}</dt>
            <dd className="break-words text-content-default">{children}</dd>
        </div>
    );
}

export function LineTraceSheet({ lineId, onClose }: { lineId: string; onClose: () => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const read = useTenantSWR<LineTraceWire>(`/erp/journal-lines/${lineId}/trace`);
    const trace = read.data;
    const title = trace ? t('erp.journal.trace.title', { line: trace.line.lineNo }) : t('erp.journal.colLine');
    const description = t('erp.journal.trace.description');

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body>
                {read.error && (
                    <InlineNotice variant="error" id="erp-line-trace-error">
                        {t('erp.journal.trace.loadFailed')}
                    </InlineNotice>
                )}
                {trace && (
                    <div className="space-y-section" id="erp-line-trace">
                        <section className="space-y-default">
                            <ShadedRow>
                                <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                                <Field label={t('erp.journal.trace.account')}>
                                    <Link
                                        href={`/t/${tenantSlug}/erp/ledger/accounts/${trace.line.account.id}`}
                                        prefetch={false}
                                        className="text-content-emphasis underline"
                                        id="erp-line-trace-account"
                                    >
                                        {trace.line.account.code} {trace.line.account.label}
                                    </Link>
                                </Field>
                                <Field label={t('erp.journal.colDebit')}>{ledgerAmountText(trace.line.debit, trace.line.currency, locale)}</Field>
                                <Field label={t('erp.journal.colCredit')}>{ledgerAmountText(trace.line.credit, trace.line.currency, locale)}</Field>
                                {trace.line.sourceCurrency !== trace.line.currency && (
                                    <>
                                        <Field label={t('erp.journal.colAmount')}>
                                            {ledgerAmountText(trace.line.sourceAmount, trace.line.sourceCurrency, locale)}
                                        </Field>
                                        <Field label={t('erp.journal.trace.rate')}>{trace.line.rate ?? '—'}</Field>
                                    </>
                                )}
                                <Field label={t('erp.journal.colDocument')}>{trace.line.documentRef ?? '—'}</Field>
                                <Field label={t('erp.journal.colMemo')}>{trace.line.memo ?? '—'}</Field>
                                </dl>
                            </ShadedRow>
                        </section>

                        <section className="space-y-default">
                            <Heading level={3}>{t('erp.journal.trace.journal')}</Heading>
                            <ShadedRow className="flex flex-wrap items-center gap-compact text-sm">
                                <Link
                                    href={`/t/${tenantSlug}/erp/journals/${trace.journal.id}`}
                                    prefetch={false}
                                    className="font-medium text-content-emphasis underline"
                                    id="erp-line-trace-journal"
                                >
                                    {trace.journal.number === null
                                        ? t('erp.journal.titleDraft')
                                        : t('erp.journal.title', { number: trace.journal.number })}
                                </Link>
                                <StatusBadge variant={ERP_JOURNAL_STATUS_VARIANT[trace.journal.status as ErpJournalStatusValue] ?? 'neutral'} size="sm">
                                    {t(`erp.journals.status.${trace.journal.status}`)}
                                </StatusBadge>
                                <span className="text-content-muted">{formatDate(trace.journal.entryDate)}</span>
                                <span className="text-content-muted">{trace.journal.periodCode}</span>
                            </ShadedRow>
                            {trace.journal.reversedBy && (
                                <p className="text-sm text-content-muted">
                                    {t('erp.journal.reversedBy')}{' '}
                                    <Link href={`/t/${tenantSlug}/erp/journals/${trace.journal.reversedBy.id}`} prefetch={false} className="text-content-emphasis underline">
                                        {t('erp.journal.openReversal')}
                                    </Link>
                                </p>
                            )}
                        </section>

                        <section className="space-y-default">
                            <Heading level={3}>{t('erp.journal.tabSource')}</Heading>
                            <JournalSourcePanel source={trace.source} />
                        </section>

                        <section className="space-y-default">
                            <Heading level={3}>{t('erp.journal.trace.openItem')}</Heading>
                            {trace.openItem ? (
                                <ShadedRow className="flex flex-wrap items-center gap-compact text-sm" id="erp-line-trace-open-item">
                                    <span className="tabular-nums">{ledgerAmountText(trace.openItem.amount, trace.openItem.currency, locale)}</span>
                                    {trace.openItem.documentRef && <span className="text-content-muted">{trace.openItem.documentRef}</span>}
                                </ShadedRow>
                            ) : (
                                <p className="text-sm text-content-muted">{t('erp.journal.trace.openItemNone')}</p>
                            )}
                        </section>
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
