'use client';

/**
 * An entry's attempts to issue its invoice through an accounting connection
 * (Inflect Business P07.3c over P07.3a), newest first: which book, when and
 * by whom, how each settled and why, the invoice the book named, and how a
 * reconciliation settled one whose outcome was unknown.
 *
 * An attempt whose outcome is unknown is the one thing to settle: the book
 * may hold its invoice, so no new attempt, handoff or typed number can reach
 * the entry until finance reconciles it from the book. The section says so
 * and offers the reconciliation as the server decides it (`canReconcile`).
 */
import { Scale } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tooltip } from '@/components/ui/tooltip';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmT } from '../_shared/use-crm-ui';
import { ATTEMPT_STATE_VARIANT, attemptOutcomeKey, attemptResolutionKey, unknownAttempt, type AttemptWire } from './finance-ui';

export function InvoiceAttempts({
    attempts,
    canReconcile,
    connectionLabel,
    memberName,
    onReconcile,
}: {
    attempts: readonly AttemptWire[];
    canReconcile: boolean;
    connectionLabel: (connectionId: string) => string;
    memberName: (userId: string | null) => string | null;
    onReconcile: (attempt: AttemptWire) => void;
}) {
    const t = useCrmT();
    if (attempts.length === 0) return null;
    const unknown = unknownAttempt(attempts);
    return (
        <section aria-labelledby="crm-finance-attempts-title" className="space-y-default" id="crm-finance-attempts">
            <Heading level={3} id="crm-finance-attempts-title">
                {t('crm.finance.attempt.title')}
            </Heading>
            {unknown && (
                <InlineNotice variant="warning" id="crm-finance-attempt-unknown">
                    {t('crm.finance.attempt.unknownNotice')}
                </InlineNotice>
            )}
            <ol className="space-y-compact" id="crm-finance-attempt-list">
                {attempts.map((a) => {
                    const outcomeKey = attemptOutcomeKey(a.outcomeCode);
                    const resolutionKey = attemptResolutionKey(a.resolutionReasonCode);
                    return (
                        <ShadedRow as="li" key={a.id} className="space-y-tight text-sm" id={`crm-finance-attempt-${a.id}`}>
                            <div className="flex flex-wrap items-center gap-compact">
                                <span className="font-medium text-content-default">
                                    {t('crm.finance.attempt.heading', { number: a.attemptNumber, book: connectionLabel(a.connectionId) })}
                                </span>
                                <StatusBadge variant={ATTEMPT_STATE_VARIANT[a.effectiveState]} size="sm" id={`crm-finance-attempt-state-${a.id}`}>
                                    {t(`crm.finance.attempt.state.${a.effectiveState}`)}
                                </StatusBadge>
                                {canReconcile && a.effectiveState === 'UNKNOWN' && (
                                    <Button variant="secondary" size="sm" icon={<Scale />} onClick={() => onReconcile(a)} id="crm-finance-reconcile">
                                        {t('crm.finance.reconcile.action')}
                                    </Button>
                                )}
                            </div>
                            <p className="text-xs text-content-muted">
                                {/* A recovered attempt was sent in the timeline a restore lost: its own time is when CRM read the book. */}
                                {t(a.recoveredFromBookAt ? 'crm.finance.attempt.recoveredBy' : 'crm.finance.attempt.sentBy', {
                                    when: formatDateTime(a.recoveredFromBookAt ?? a.dispatchedAt),
                                    who: memberName(a.startedByUserId) ?? t('crm.common.unknownMember'),
                                })}
                                {' · '}
                                <Tooltip content={t('crm.finance.attempt.tagHint')}>
                                    <code tabIndex={0}>{a.attemptReference}</code>
                                </Tooltip>
                            </p>
                            {outcomeKey && <p className="text-xs text-content-muted">{t(outcomeKey)}</p>}
                            {a.providerInvoiceId && (
                                <p className="text-xs text-content-default">
                                    {a.providerInvoiceNumber
                                        ? t('crm.finance.attempt.invoice', { number: a.providerInvoiceNumber, id: a.providerInvoiceId })
                                        : t('crm.finance.attempt.invoiceNoNumber', { id: a.providerInvoiceId })}
                                </p>
                            )}
                            {a.resolvedAt && (
                                <p className="text-xs text-content-muted">
                                    {t('crm.finance.attempt.reconciled', {
                                        when: formatDateTime(a.resolvedAt),
                                        who: memberName(a.resolvedByUserId) ?? t('crm.common.unknownMember'),
                                    })}
                                    {resolutionKey ? ` · ${t(resolutionKey)}` : ''}
                                </p>
                            )}
                            {a.note && <p className="whitespace-pre-wrap break-words text-content-default">{a.note}</p>}
                        </ShadedRow>
                    );
                })}
            </ol>
        </section>
    );
}
