'use client';

/**
 * One decision (Inflect Business P17), beside the list: the document it is
 * about, the codes and amounts, what supports it, and the decisions the same
 * document had before. Accept and Decline are offered as the server decides
 * them, which is never to the person who recorded it.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { taxEntryVariant, taxMoney, type TaxEntryDetailWire } from '@/lib/erp/tax-ui';
import { EntryDecisionModal } from './EntryDecisionModal';
import { LeaveOutModal } from './LeaveOutModal';

export function EntrySheet({
    entryId,
    periods,
    today,
    onClose,
    onChanged,
}: {
    entryId: string;
    periods: readonly string[];
    today: string;
    onClose: () => void;
    onChanged: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const toast = useToast();
    const read = useTenantSWR<TaxEntryDetailWire>(`/erp/tax/entries/${entryId}`);
    const [deciding, setDeciding] = useState<'ACCEPT' | 'DECLINE' | null>(null);
    const [leavingOut, setLeavingOut] = useState(false);
    const entry = read.data?.entry ?? null;
    const can = read.data?.can;
    const replaced = read.data?.history.find((h) => h.id === entry?.supersedesEntryId);
    const title = entry ? t('erp.tax.entry.title', { number: entry.documentNumber }) : t('erp.tax.entry.titleLoading');
    const done = (message: string) => {
        setDeciding(null);
        setLeavingOut(false);
        void read.mutate();
        onChanged(message);
    };
    const stale = () => {
        setDeciding(null);
        toast.error(t('erp.tax.refusal.ERP_STALE_VERSION'));
        void read.mutate();
    };

    const facts: Array<{ label: string; value: string }> = entry
        ? [
              { label: t('erp.tax.entry.source'), value: t(`erp.tax.sourceKind.${entry.sourceKind}`) },
              { label: t('erp.tax.entry.document'), value: t(`erp.tax.documentCode.${entry.documentCode}`) },
              { label: t('erp.tax.entry.documentDay'), value: formatDate(entry.documentDay) },
              { label: t('erp.tax.classify.taxPointDay'), value: formatDate(entry.taxPointDay) },
              { label: t('erp.tax.documents.colCounterparty'), value: entry.counterparty.legalName },
              { label: t('erp.tax.entry.identifier'), value: entry.counterparty.vatNumber ?? entry.counterparty.companyNumber ?? '—' },
              { label: t('erp.tax.entry.reportedIn'), value: entry.periodCode },
              { label: t('erp.tax.entry.belongsTo'), value: entry.originPeriodCode },
              { label: t('erp.tax.supportRef'), value: entry.supportRef ?? '—' },
              ...(entry.numberStanding
                  ? [
                        { label: t('erp.tax.number.atDecision'), value: t(`erp.tax.number.standing.${entry.numberStanding}`) },
                        { label: t('erp.tax.number.proof'), value: entry.numberProofRef ?? '—' },
                    ]
                  : []),
              {
                  label: t('erp.tax.classify.evidence'),
                  value: entry.evidenceCodes.map((c) => t(`erp.tax.evidence.${c}`)).join(', ') || '—',
              },
          ]
        : [];

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.tax.entry.description')} />
            <Sheet.Body>
                {!entry ? (
                    read.error ? (
                        <InlineNotice variant="error">{t('erp.tax.entry.loadFailed')}</InlineNotice>
                    ) : (
                        <p className="text-sm text-content-muted">{t('erp.tax.loading')}</p>
                    )
                ) : (
                    <div className="space-y-section" id="erp-tax-entry">
                        <div className="space-y-default">
                            <div className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={taxEntryVariant(entry.entryStatus)}>{t(`erp.tax.entryStatus.${entry.entryStatus}`)}</StatusBadge>
                                {entry.exclusionCode && <span className="text-sm text-content-muted">{t(`erp.tax.exclusion.${entry.exclusionCode}`)}</span>}
                                {entry.correctionBasis && <span className="text-sm text-content-muted">{t(`erp.tax.correction.${entry.correctionBasis}`)}</span>}
                            </div>
                            {entry.blockCode && (
                                <InlineNotice variant="error" id="erp-tax-entry-blocked">
                                    {t('erp.tax.entry.blocked', { reason: t(`erp.tax.block.${entry.blockCode}`) })}
                                </InlineNotice>
                            )}
                            {entry.entryStatus === 'HELD' && entry.holdCode && (
                                <InlineNotice variant="info" id="erp-tax-entry-held">
                                    {t(`erp.tax.hold.${entry.holdCode}`)}
                                </InlineNotice>
                            )}
                            {entry.decidedAlone && (
                                <InlineNotice variant="warning" id="erp-tax-entry-alone">
                                    {t('erp.tax.entry.decidedAlone')}
                                </InlineNotice>
                            )}
                            {(can?.decide || (can?.replace && entry.sourceKind === 'MANUAL')) && (
                                <div className="flex flex-wrap gap-compact">
                                    {can.decide && !entry.blockCode && (
                                        <Button variant="secondary" onClick={() => setDeciding('ACCEPT')} id="erp-tax-entry-accept">
                                            {t('erp.tax.entry.accept')}
                                        </Button>
                                    )}
                                    {can.decide && (
                                        <Button variant="secondary" onClick={() => setDeciding('DECLINE')} id="erp-tax-entry-decline">
                                            {t('erp.tax.entry.decline')}
                                        </Button>
                                    )}
                                    {can.replace && entry.sourceKind === 'MANUAL' && entry.entryStatus !== 'EXCLUDED' && (
                                        <Button variant="secondary" onClick={() => setLeavingOut(true)} id="erp-tax-entry-leave-out">
                                            {t('erp.tax.leaveOut.confirm')}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </div>

                        <section className="space-y-default" aria-label={t('erp.tax.entry.lines')}>
                            <Heading level={3}>{t('erp.tax.entry.lines')}</Heading>
                            {entry.lines.length === 0 ? (
                                <p className="text-sm text-content-muted">{t('erp.tax.entry.amountsNone')}</p>
                            ) : (
                                <ul className="space-y-compact">
                                    {entry.lines.map((line, i) => (
                                        <li key={i}>
                                            <ShadedRow>
                                                <div className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                                                    <span className="text-content-default">
                                                        {t(`erp.tax.code.${line.taxCode}`)}
                                                        {line.deduction && <span className="text-content-muted"> · {t(`erp.tax.deduction.${line.deduction}`)}</span>}
                                                    </span>
                                                    <span className="tabular-nums text-content-emphasis">
                                                        {t('erp.tax.entry.amounts', {
                                                            base: taxMoney(line.baseMinor, entry.currency, locale),
                                                            vat: taxMoney(line.vatMinor, entry.currency, locale),
                                                        })}
                                                    </span>
                                                </div>
                                            </ShadedRow>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>

                        <ShadedRow>
                            <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                                {facts.map((fact) => (
                                    <div key={fact.label}>
                                        <dt className="text-content-muted">{fact.label}</dt>
                                        <dd className="break-words text-content-default">{fact.value}</dd>
                                    </div>
                                ))}
                            </dl>
                        </ShadedRow>

                        {(read.data?.history.length ?? 0) > 0 && (
                            <section className="space-y-default" aria-label={t('erp.tax.entry.history')}>
                                <Heading level={3}>{t('erp.tax.entry.history')}</Heading>
                                <ul className="space-y-compact text-sm">
                                    {read.data?.history.map((earlier) => (
                                        <li key={earlier.id} className="flex flex-wrap items-center gap-compact">
                                            <StatusBadge variant={taxEntryVariant(earlier.entryStatus)}>{t(`erp.tax.entryStatus.${earlier.entryStatus}`)}</StatusBadge>
                                            <span className="text-content-muted">
                                                {t('erp.tax.entry.historyLine', { period: earlier.periodCode, at: formatDateTime(earlier.createdAt) })}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}
                    </div>
                )}
            </Sheet.Body>
            {entry && deciding && (
                <EntryDecisionModal
                    entry={entry}
                    outcome={deciding}
                    own={read.data?.own ?? false}
                    periods={periods}
                    today={today}
                    reported={replaced !== undefined && replaced.entryStatus !== 'EXCLUDED' && replaced.periodCode === entry.periodCode}
                    onClose={() => setDeciding(null)}
                    onStale={stale}
                    onDone={() => done(t(deciding === 'ACCEPT' ? 'erp.tax.entry.accepted' : 'erp.tax.entry.declined'))}
                />
            )}
            {entry && leavingOut && (
                <LeaveOutModal entry={entry} onClose={() => setLeavingOut(false)} onDone={(status) => done(t(`erp.tax.recorded.${status}`))} />
            )}
        </Sheet>
    );
}
