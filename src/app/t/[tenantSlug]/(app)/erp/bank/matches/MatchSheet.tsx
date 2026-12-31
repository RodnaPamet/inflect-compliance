'use client';

/**
 * One bank match in full (Inflect Business P20.3): the bank transactions,
 * what each part paid and what stays open, why it was proposed, what
 * approving does to each bank account in the books, and three references
 * kept apart, because a bank match proves no filing. The steps offered are
 * exactly those the server says this person may take, so nobody is offered
 * the approval of a match they proposed.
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
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import { BANK_MATCH_STATUS_VARIANT, bankAmountText, isZeroAmount, unsignedText, type BankMatchAnswer, type BankMatchStatusValue, type BankMatchWire } from '@/lib/erp/bank-match-ui';
import { MatchDecisionModal, type MatchStep } from './MatchDecisionModal';

type Target = BankMatchWire['targets'][number];
type Balances = NonNullable<BankMatchWire['bankBalances']>;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-content-muted">{label}</dt>
            <dd className="break-words text-content-default">{children}</dd>
        </div>
    );
}

export function MatchSheet({
    matchId,
    nameOf,
    onClose,
    onOpenMatch,
    onChanged,
}: {
    matchId: string;
    nameOf: (userId: string | null) => string;
    onClose: () => void;
    onOpenMatch: (matchId: string) => void;
    /** The match changed: the list reads itself again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const viewerId = useCurrentUserId();
    const read = useTenantSWR<BankMatchWire>(`/erp/bank-matches/${matchId}`);
    const match = read.data ?? null;

    const [step, setStep] = useState<MatchStep | null>(null);
    const [notice, setNotice] = useState<{ variant: 'success' | 'warning'; text: string } | null>(null);
    // The balances the approval was given on, now in force; the answer no longer carries a "before".
    const [approvedBalances, setApprovedBalances] = useState<Balances | null>(null);

    function done(taken: MatchStep, answer: BankMatchAnswer) {
        if (taken === 'approve' && match?.bankBalances) setApprovedBalances(match.bankBalances);
        else setApprovedBalances(null);
        setStep(null);
        setNotice({ variant: 'success', text: t(`erp.bankWork.matches.done.${taken}`) });
        void read.mutate(answer.match, { revalidate: false });
        onChanged();
    }
    function stale() {
        setStep(null);
        setNotice({ variant: 'warning', text: t('erp.bankWork.matches.stale') });
        void read.mutate();
        onChanged();
    }

    const money = (text: string, currency = match?.currency ?? 'EUR') => bankAmountText(text, currency, locale);
    const targetName = (target: Target) =>
        [target.documentRef ?? (target.kind === 'OPEN_ITEM' ? t('erp.bankWork.transactions.noDocument') : null), target.counterpartyName, target.accountLabel && target.kind !== 'OPEN_ITEM' ? `${target.accountCode} · ${target.accountLabel}` : null]
            .filter(Boolean)
            .join(' · ');

    const title = t('erp.bankWork.matches.sheetTitle');
    const description = match ? `${money(match.cash)} · ${formatDate(match.entryDay)}` : undefined;
    const waiting = match?.status === 'PROPOSED' && !match.can.decide;
    const waitingUnmatch = match?.status === 'UNMATCH_REQUESTED' && !match.can.decideUnmatch;
    const whoDecides = (askedBy: string | null) => t(askedBy !== null && askedBy === viewerId ? 'erp.bankWork.matches.ownRequest' : 'erp.bankWork.matches.otherDecides');

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-bank-match">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="erp-bank-match-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {read.error && !match && (
                        <InlineNotice variant="error" id="erp-bank-match-error">
                            {t('erp.bankWork.matches.matchFailed')}
                        </InlineNotice>
                    )}
                    {!match && !read.error && <p className="text-sm text-content-muted">{t('erp.bankWork.matches.loading')}</p>}
                    {match && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={BANK_MATCH_STATUS_VARIANT[match.status as BankMatchStatusValue]}>{t(`erp.bankWork.matches.status.${match.status}`)}</StatusBadge>
                                    <span className="text-sm text-content-muted">
                                        {t(match.source === 'AGENT' ? 'erp.bankWork.matches.proposedByAgent' : 'erp.bankWork.matches.proposedBy', {
                                            name: nameOf(match.proposedByUserId),
                                            day: formatDate(match.createdAt),
                                        })}
                                    </span>
                                </div>
                                {(match.can.decide || match.can.withdraw || match.can.requestUnmatch || match.can.decideUnmatch) && (
                                    <div className="flex flex-wrap gap-compact" id="erp-bank-match-actions">
                                        {match.can.decide && (
                                            <>
                                                <Button variant="secondary" onClick={() => setStep('approve')} id="erp-bank-match-approve">
                                                    {t('erp.bankWork.matches.step.approve')}
                                                </Button>
                                                {/* One person who may do both takes their own match back; rejecting is for somebody else's. */}
                                                {!match.can.withdraw && (
                                                    <Button variant="secondary" onClick={() => setStep('reject')} id="erp-bank-match-reject">
                                                        {t('erp.bankWork.matches.step.reject')}
                                                    </Button>
                                                )}
                                            </>
                                        )}
                                        {match.can.withdraw && (
                                            <Button variant="secondary" onClick={() => setStep('withdraw')} id="erp-bank-match-withdraw">
                                                {t('erp.bankWork.matches.step.withdraw')}
                                            </Button>
                                        )}
                                        {match.can.requestUnmatch && (
                                            <Button variant="secondary" onClick={() => setStep('unmatch')} id="erp-bank-match-unmatch">
                                                {t('erp.bankWork.matches.step.unmatch')}
                                            </Button>
                                        )}
                                        {match.can.decideUnmatch && (
                                            <>
                                                <Button variant="secondary" onClick={() => setStep('approveUnmatch')} id="erp-bank-match-approve-unmatch">
                                                    {t('erp.bankWork.matches.step.approveUnmatch')}
                                                </Button>
                                                <Button variant="secondary" onClick={() => setStep('declineUnmatch')} id="erp-bank-match-decline-unmatch">
                                                    {t('erp.bankWork.matches.step.declineUnmatch')}
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                )}
                                {(waiting || waitingUnmatch) && (
                                    <p className="text-sm text-content-muted" id="erp-bank-match-waiting">
                                        {whoDecides(waiting ? match.proposedByUserId : (match.unmatch?.requestedByUserId ?? null))}
                                    </p>
                                )}
                            </div>

                            <section className="space-y-default">
                                <Heading level={2}>{t('erp.bankWork.matches.why')}</Heading>
                                <ul className="list-disc space-y-tight pl-5 text-sm text-content-default" id="erp-bank-match-reasons">
                                    {match.reasons.map((reason) => (
                                        <li key={reason}>{t(`erp.bankWork.transactions.reason.${reason}`)}</li>
                                    ))}
                                </ul>
                                {match.note && <p className="break-words text-sm text-content-default">{t('erp.bankWork.matches.note', { note: match.note })}</p>}
                            </section>

                            <section className="space-y-default">
                                <Heading level={2}>{t('erp.bankWork.matches.paid')}</Heading>
                                {match.targets.length === 0 && <p className="text-sm text-content-muted">{t('erp.bankWork.matches.ownTransferDesc')}</p>}
                                <ul className="space-y-compact">
                                    {match.targets.map((target, index) => (
                                        <ShadedRow as="li" key={index} padding="none" className="space-y-tight p-default text-sm" data-testid="erp-bank-match-target">
                                            <div className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                                                <span className="min-w-0 break-words text-content-default">
                                                    <span className="text-content-muted">{t(`erp.bankWork.matches.targetKind.${target.kind}`)}</span>
                                                    {targetName(target) && ` · ${targetName(target)}`}
                                                </span>
                                                <span className="tabular-nums text-content-emphasis">{money(target.amount)}</span>
                                            </div>
                                            {target.openNow !== null && (
                                                <p className="tabular-nums text-content-muted">
                                                    {target.openAfter !== null
                                                        ? isZeroAmount(target.openAfter)
                                                            ? t('erp.bankWork.matches.closes', { now: money(unsignedText(target.openNow)) })
                                                            : t('erp.bankWork.matches.staysOpen', { now: money(unsignedText(target.openNow)), after: money(unsignedText(target.openAfter)) })
                                                        : isZeroAmount(target.openNow)
                                                          ? t('erp.bankWork.matches.closed')
                                                          : t('erp.bankWork.matches.openNow', { now: money(unsignedText(target.openNow)) })}
                                                </p>
                                            )}
                                            {target.returnsMatchId && (
                                                <Button variant="ghost" size="sm" onClick={() => onOpenMatch(target.returnsMatchId as string)}>
                                                    {t('erp.bankWork.transactions.openReturned')}
                                                </Button>
                                            )}
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </section>

                            {(match.bankBalances ?? approvedBalances) && (
                                <section className="space-y-default" id="erp-bank-match-balances">
                                    <Heading level={2}>{t(match.bankBalances ? 'erp.bankWork.matches.balances' : 'erp.bankWork.matches.balancesNow')}</Heading>
                                    <ul className="space-y-compact text-sm">
                                        {(match.bankBalances ?? approvedBalances ?? []).map((b) => (
                                            <li key={b.bankAccountId} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                                                <span className="min-w-0 break-words text-content-default">{b.label}</span>
                                                <span className="tabular-nums text-content-emphasis">
                                                    {t('erp.bankWork.matches.balanceMove', { before: money(b.before), after: money(b.after) })}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            )}

                            <section className="space-y-default">
                                <Heading level={2}>{t('erp.bankWork.matches.transactions')}</Heading>
                                <ul className="space-y-compact">
                                    {match.movements.map((m) => (
                                        <ShadedRow as="li" key={m.id} padding="none" className="space-y-tight p-default text-sm" data-testid="erp-bank-match-transaction">
                                            <div className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                                                <Link href={tenantHref(`/erp/bank/transactions?transaction=${m.id}`)} prefetch={false} className="min-w-0 break-words text-content-emphasis underline">
                                                    {m.payer ?? m.reference ?? m.bankAccountLabel}
                                                </Link>
                                                <span className="tabular-nums text-content-emphasis">{money(m.taken, m.currency)}</span>
                                            </div>
                                            <p className="break-words text-content-muted">{[formatDate(m.bookingDay), m.bankAccountLabel, m.reference].filter(Boolean).join(' · ')}</p>
                                            {m.currency !== match.currency && (
                                                <p className="tabular-nums text-content-muted">{t('erp.bankWork.matches.atRate', { rate: m.rate, amount: money(m.inBookCurrency) })}</p>
                                            )}
                                            {!isZeroAmount(m.unmatchedAfter) && (
                                                <p className="tabular-nums text-content-muted">{t('erp.bankWork.matches.unmatchedAfter', { amount: money(m.unmatchedAfter, m.currency) })}</p>
                                            )}
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </section>

                            <section className="space-y-default" id="erp-bank-match-references">
                                <Heading level={2}>{t('erp.bankWork.matches.references')}</Heading>
                                <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-3">
                                    <Field label={t('erp.bankWork.matches.refInvoice')}>{match.references.documents.join(', ') || t('erp.bankWork.matches.refNone')}</Field>
                                    <Field label={t('erp.bankWork.matches.refPayment')}>{match.references.payments.join(', ') || t('erp.bankWork.matches.refNone')}</Field>
                                    <Field label={t('erp.bankWork.matches.refReceipt')}>{match.references.fiscalReceipt ?? t('erp.bankWork.matches.refNone')}</Field>
                                </dl>
                                <p className="text-sm text-content-muted">{t('erp.bankWork.matches.filingNotProven')}</p>
                            </section>

                            {(match.decidedByUserId || match.unmatch || match.journalId || match.returnedByMatchId) && (
                                <section className="space-y-default" id="erp-bank-match-history">
                                    <Heading level={2}>{t('erp.bankWork.matches.history')}</Heading>
                                    <ul className="space-y-tight text-sm text-content-default">
                                        {match.decidedAt && (
                                            <li>
                                                {match.rejectionCode
                                                    ? t('erp.bankWork.matches.rejectedBy', {
                                                          name: nameOf(match.decidedByUserId),
                                                          day: formatDate(match.decidedAt),
                                                          reason: t(`erp.bankWork.matches.rejection.${match.rejectionCode}`),
                                                      })
                                                    : t(match.decidedAlone ? 'erp.bankWork.matches.approvedAlone' : 'erp.bankWork.matches.approvedBy', { name: nameOf(match.decidedByUserId), day: formatDate(match.decidedAt) })}
                                            </li>
                                        )}
                                        {match.unmatch && (
                                            <li>
                                                {t('erp.bankWork.matches.unmatchAskedBy', {
                                                    name: nameOf(match.unmatch.requestedByUserId),
                                                    day: formatDate(match.unmatch.requestedAt),
                                                    reason: t(`erp.bankWork.matches.unmatchReason.${match.unmatch.code}`),
                                                    postingDay: formatDate(match.unmatch.day),
                                                })}
                                            </li>
                                        )}
                                        {match.unmatch?.decidedAt && (
                                            <li>
                                                {t(match.unmatch.decidedAlone ? 'erp.bankWork.matches.unmatchApprovedAlone' : 'erp.bankWork.matches.unmatchApprovedBy', {
                                                    name: nameOf(match.unmatch.decidedByUserId),
                                                    day: formatDate(match.unmatch.decidedAt),
                                                })}
                                            </li>
                                        )}
                                    </ul>
                                    <div className="flex flex-wrap gap-default text-sm">
                                        {match.journalId && (
                                            <Link href={tenantHref(`/erp/journals/${match.journalId}`)} prefetch={false} className="text-content-emphasis underline" id="erp-bank-match-journal">
                                                {t('erp.bankWork.matches.openJournal')}
                                            </Link>
                                        )}
                                        {match.reversalJournalId && (
                                            <Link href={tenantHref(`/erp/journals/${match.reversalJournalId}`)} prefetch={false} className="text-content-emphasis underline">
                                                {t('erp.bankWork.matches.openReversal')}
                                            </Link>
                                        )}
                                    </div>
                                    {match.returnedByMatchId && (
                                        <Button variant="ghost" size="sm" onClick={() => onOpenMatch(match.returnedByMatchId as string)}>
                                            {t('erp.bankWork.matches.openReturn')}
                                        </Button>
                                    )}
                                </section>
                            )}
                        </>
                    )}
                </div>
                {match && step && <MatchDecisionModal key={step} step={step} match={match} onClose={() => setStep(null)} onDone={(answer) => done(step, answer)} onStale={stale} />}
            </Sheet.Body>
        </Sheet>
    );
}
