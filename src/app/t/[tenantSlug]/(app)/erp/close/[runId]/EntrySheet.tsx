'use client';

/**
 * One closing entry (Inflect Business P18): its lines, the document behind it,
 * its journals, and for a computed entry the balances it was computed from.
 * The person who proposed it may withdraw it, and decides on it only where the
 * book lets one person approve.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { ERP_CLOSE_ADJUSTMENT_KINDS } from '@/lib/erp/close/codes';
import {
    CLOSE_ADJUSTMENT_VARIANT,
    CLOSE_BALANCE_KINDS,
    CLOSE_CLOSED_CODES,
    closeBase,
    closeCodeKey,
    closeMoney,
    closeVariant,
    type CloseAdjustmentRow,
    type CloseRights,
    type CloseRunWire,
} from '@/lib/erp/close/close-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { DecisionModal, type CloseDecisionStep } from '../DecisionModal';

export function EntrySheet({
    run,
    entry,
    rights,
    working,
    nameOf,
    onClose,
    onStale,
    onDone,
}: {
    run: CloseRunWire;
    entry: CloseAdjustmentRow;
    rights: CloseRights;
    /** Whether the close still takes decisions. */
    working: boolean;
    nameOf: (id: string | null) => string;
    onClose: () => void;
    onStale: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const [step, setStep] = useState<CloseDecisionStep | null>(null);
    const waiting = working && entry.adjustmentStatus === 'PROPOSED';
    const own = entry.proposedByUserId === rights.userId;
    // Approving posts a journal, so it asks for both keys, as the server does.
    const decides: CloseDecisionStep[] = !rights.approve ? [] : rights.prepare ? ['approve', 'reject'] : ['reject'];
    const steps: CloseDecisionStep[] = !waiting
        ? []
        : [...(!own || rights.onePersonAllowed ? decides : []), ...(own && rights.prepare ? (['withdraw'] as const) : [])];
    const title = t('erp.close.entries.name', { no: entry.adjustmentNo });
    const money = (minor: string, currency = run.currency) => closeMoney(minor, currency, locale);
    const { remeasurement, transfer } = entry;

    const facts = [
        { label: t('erp.close.propose.kind'), value: t(`erp.close.adjustmentKind.${closeCodeKey(ERP_CLOSE_ADJUSTMENT_KINDS, entry.adjustmentKind)}`) },
        { label: t('erp.close.evidence'), value: entry.evidenceReference },
        { label: t('erp.close.entries.proposedBy'), value: `${nameOf(entry.proposedByUserId)}, ${formatDateTime(entry.createdAt)}` },
        ...(entry.decidedAt ? [{ label: t('erp.close.decidedBy'), value: `${nameOf(entry.decidedByUserId)}, ${formatDateTime(entry.decidedAt)}` }] : []),
        ...(entry.closedCode ? [{ label: t('erp.close.decisionReason'), value: t(`erp.close.closed.${closeCodeKey(CLOSE_CLOSED_CODES, entry.closedCode)}`) }] : []),
        ...(entry.reversesOn ? [{ label: t('erp.close.propose.reversesOn'), value: formatDate(entry.reversesOn) }] : []),
    ];
    const journals = [
        { id: entry.journalId, label: t('erp.close.entries.journal') },
        { id: entry.reversalJournalId, label: t('erp.close.entries.reversalJournal') },
    ].filter((j): j is { id: string; label: string } => j.id !== null);

    return (
        <Sheet open onOpenChange={(open) => !open && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.close.entries.sheetDescription', { month: entry.periodCode })} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-close-entry-sheet">
                    <div className="flex flex-wrap items-center gap-compact">
                        <StatusBadge variant={closeVariant(CLOSE_ADJUSTMENT_VARIANT, entry.adjustmentStatus)}>
                            {t(`erp.close.adjustmentStatus.${closeCodeKey(CLOSE_ADJUSTMENT_VARIANT, entry.adjustmentStatus)}`)}
                        </StatusBadge>
                        {entry.approvedAlone && <StatusBadge variant="warning">{t('erp.close.approvedAlone')}</StatusBadge>}
                        {steps.map((s) => (
                            <Button key={s} variant="secondary" size="sm" onClick={() => setStep(s)} id={`erp-close-entry-${s}`}>
                                {t(`erp.close.step.${s}`)}
                            </Button>
                        ))}
                    </div>
                    {waiting && !steps.includes('approve') && (
                        <InlineNotice variant="info" id="erp-close-entry-waits">
                            {t(own && !rights.onePersonAllowed ? 'erp.close.waitsForOther' : 'erp.close.waitsForApprover')}
                        </InlineNotice>
                    )}
                    <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                        {facts.map((f) => (
                            <div key={f.label} className="min-w-0">
                                <dt className="text-content-muted">{f.label}</dt>
                                <dd className="break-words text-content-default">{f.value}</dd>
                            </div>
                        ))}
                    </dl>
                    {journals.length > 0 && (
                        <p className="flex flex-wrap gap-default text-sm">
                            {journals.map((j) => (
                                <Link key={j.id} href={`/t/${tenantSlug}/erp/journals/${j.id}?book=${encodeURIComponent(run.bookId)}`} prefetch={false} className="text-content-emphasis underline">
                                    {j.label}
                                </Link>
                            ))}
                        </p>
                    )}
                    {transfer && transfer.remaining > 0 && (
                        <InlineNotice variant="warning" id="erp-close-entry-remaining">
                            {t('erp.close.entries.remaining', { count: transfer.remaining })}
                        </InlineNotice>
                    )}
                    <section className="space-y-compact" aria-label={t('erp.close.entries.lines')}>
                        <Heading level={2}>{t('erp.close.entries.lines')}</Heading>
                        {entry.lines.length === 0 ? (
                            <p className="text-sm text-content-muted">{t('erp.close.entries.noDifference')}</p>
                        ) : (
                            <ul className="space-y-compact text-sm">
                                {entry.lines.map((l, i) => (
                                    <ShadedRow as="li" key={`${l.accountCode}:${i}`} className="flex flex-wrap items-baseline justify-between gap-compact">
                                        <span className="min-w-0 break-words">
                                            <span className="font-mono text-content-emphasis">{l.accountCode}</span>
                                            <span className="text-content-muted"> {[t(`erp.close.side.${l.side}`), l.costCenter, l.project, l.department].filter(Boolean).join(', ')}</span>
                                        </span>
                                        <span className="tabular-nums text-content-default">{money(l.amountMinor)}</span>
                                    </ShadedRow>
                                ))}
                            </ul>
                        )}
                    </section>
                    {remeasurement && (
                        <section className="space-y-compact text-sm" aria-label={t('erp.close.entries.balances')}>
                            <Heading level={2}>{t('erp.close.entries.balances')}</Heading>
                            <ul className="space-y-tight text-content-muted">
                                {Object.entries(remeasurement.rates).map(([foreign, rate]) => (
                                    <li key={foreign}>{t('erp.close.entries.rate', { foreign, rate, currency: run.currency })}</li>
                                ))}
                            </ul>
                            <ul className="space-y-compact">
                                {remeasurement.balances.map((b) => (
                                    <ShadedRow as="li" key={`${b.balanceKind}:${b.currency}`} className="space-y-tight">
                                        <p className="text-content-emphasis">
                                            {t(`erp.close.balanceKind.${closeCodeKey(CLOSE_BALANCE_KINDS, b.balanceKind)}`)}, {money(b.foreignMinor, b.currency)}
                                        </p>
                                        <p className="text-content-muted">{t('erp.close.entries.carrying', { amount: money(b.carryingMinor) })}</p>
                                    </ShadedRow>
                                ))}
                            </ul>
                        </section>
                    )}
                </div>
            </Sheet.Body>
            {step && (
                <DecisionModal
                    subject="adjustment"
                    step={step}
                    path={`${closeBase(run.bookId)}/adjustments/${entry.id}`}
                    version={entry.version}
                    own={own}
                    onClose={() => setStep(null)}
                    onStale={() => {
                        setStep(null);
                        onStale();
                    }}
                    onDone={() => {
                        setStep(null);
                        onDone(t(`erp.close.decide.adjustment.${step}.done`));
                    }}
                />
            )}
        </Sheet>
    );
}
