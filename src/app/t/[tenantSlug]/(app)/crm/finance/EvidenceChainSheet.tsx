'use client';

/**
 * The evidence chain of the finance entries (roadmap F5, first and second
 * gates): which handed-off, issuing, linked or in-review entries have a gap
 * in their record, and which accepted quotes finance never received, grouped by the gap, each with its age (or, for an entry
 * that no longer reconciles with its accepted quote, when it was read: that is a
 * reading of one instant, not a clock) and a way to open the entry beside the
 * list, whose sheet shows the reconciliation in detail. A quote with no entry
 * opens its own page instead, where it is offered or its order opened. Each row
 * names the customer, the issuer, the last thing confirmed about the invoice
 * and what to do next. Read-only: the sheet changes nothing, and the server
 * decides every gap (`src/lib/crm/invoice-evidence-chain.ts`).
 *
 * Each answer is worded as itself: nothing to assess (no entry handed off or
 * issued yet and no listed quote missing from finance, never "no gaps", and
 * with what is not listed said below it, because entries may well be waiting in
 * the queue), a read that was cut (each one
 * named, and no entry listed), too many entries under way to compare them all
 * with their quotes (said above whatever the other checks found, and never
 * "no gaps"), no gaps, and the gaps.
 *
 * Above every answer stands WHEN it was read. The last answer stays on screen
 * while a new one is fetched, and after a fetch that failed, so without the
 * time an old "no gaps" would read as today's.
 */
import Link from 'next/link';
import { InlineNotice } from '@/components/ui/inline-notice';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { buttonVariants } from '@/components/ui/button-variants';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CRM_EVIDENCE_GAP_CODES, type CrmEvidenceGapCode } from '@/lib/crm/invoice-evidence-chain';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { EVIDENCE_CHAIN_PATH, INTENT_STATUS_VARIANT, type EvidenceChainWire, type IntentStatusValue } from './finance-ui';

export function EvidenceChainSheet({
    onClose,
    onOpenIntent,
}: {
    onClose: () => void;
    /** Open one entry beside the list (`intent=<id>`). */
    onOpenIntent: (intentId: string) => void;
}) {
    const t = useCrmT();
    const title = t('crm.finance.evidenceChain.title');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('crm.finance.evidenceChain.description')} />
            <Sheet.Body>
                <div className="space-y-default" id="crm-finance-evidence-chain" data-testid="crm-finance-evidence-chain">
                    <EvidenceChainBody onOpenIntent={onOpenIntent} />
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

function EvidenceChainBody({ onOpenIntent }: { onOpenIntent: (intentId: string) => void }) {
    const t = useCrmT();
    const { data, error, isValidating } = useTenantSWR<EvidenceChainWire>(EVIDENCE_CHAIN_PATH);

    if (error && !data) {
        return (
            <InlineNotice variant="error" id="crm-finance-evidence-chain-error">
                {t('crm.finance.evidenceChain.loadFailed')}
            </InlineNotice>
        );
    }
    if (!data) return <p className="text-sm text-content-muted">{t('crm.finance.evidenceChain.loading')}</p>;

    const time = formatDateTime(data.now);
    return (
        <>
            {error && (
                <InlineNotice variant="warning" id="crm-finance-evidence-chain-refresh-failed">
                    {t('crm.finance.evidenceChain.refreshFailed', { time })}
                </InlineNotice>
            )}
            <p className="text-xs text-content-muted" id="crm-finance-evidence-chain-read-at">
                {t('crm.finance.evidenceChain.readAt', { time })}
                {isValidating && <> · {t('crm.finance.evidenceChain.refreshing')}</>}
            </p>
            <Verdict data={data} onOpenIntent={onOpenIntent} />
        </>
    );
}

function Verdict({ data, onOpenIntent }: { data: EvidenceChainWire; onOpenIntent: (intentId: string) => void }) {
    const t = useCrmT();
    const leftOut = (
        <p className="text-xs text-content-muted" id="crm-finance-evidence-chain-left-out">
            {t('crm.finance.evidenceChain.leftOut')}
        </p>
    );

    if (data.status === 'NOT_ASSESSED') {
        return (
            <>
                <InlineEmptyState
                    title={t('crm.finance.evidenceChain.notAssessedTitle')}
                    description={t('crm.finance.evidenceChain.notAssessedDesc')}
                />
                {leftOut}
            </>
        );
    }

    if (data.status === 'INCOMPLETE') {
        return (
            <InlineNotice variant="warning" title={t('crm.finance.evidenceChain.incompleteTitle')} id="crm-finance-evidence-chain-incomplete">
                <p>{t('crm.finance.evidenceChain.incompleteDesc')}</p>
                <ul className="mt-tight list-disc space-y-tight ps-5">
                    {data.cutReads.map((read) => (
                        <li key={read}>
                            {t('crm.finance.evidenceChain.cutRead', {
                                read: t(`crm.finance.evidenceChain.read.${read}`),
                                cap: data.caps[read],
                            })}
                        </li>
                    ))}
                </ul>
            </InlineNotice>
        );
    }

    const summary = `${t('crm.finance.evidenceChain.assessed', { count: data.assessed })} · ${t('crm.finance.evidenceChain.openOffers', { count: data.openOffers })}`;
    const thresholds = t('crm.finance.evidenceChain.thresholds', {
        handoffDays: data.thresholds.handoffLinkDays,
        issueDays: data.thresholds.issueRetryDays,
        linkDays: data.thresholds.linkRecordDays,
        offerDays: data.thresholds.acceptedOfferDays,
    });
    const scope = (
        <>
            <p className="text-xs text-content-muted">{thresholds}</p>
            {leftOut}
        </>
    );

    const partial = data.status === 'PARTIAL' && (
        <InlineNotice variant="warning" title={t('crm.finance.evidenceChain.partialTitle')} id="crm-finance-evidence-chain-partial">
            {data.reconcileCut && <p>{t('crm.finance.evidenceChain.partialDesc', { cap: data.reconcileCut.cap })}</p>}
            {data.offersCut && <p>{t('crm.finance.evidenceChain.partialOffers', { cap: data.offersCut.cap })}</p>}
        </InlineNotice>
    );

    if (data.gaps.length === 0) {
        return (
            <>
                {partial}
                <InlineEmptyState
                    title={t(data.status === 'PARTIAL' ? 'crm.finance.evidenceChain.partialNoGaps' : 'crm.finance.evidenceChain.noGapsTitle')}
                    description={summary}
                />
                {scope}
            </>
        );
    }

    return (
        <>
            {partial}
            <p className="text-sm text-content-default" id="crm-finance-evidence-chain-summary">
                {summary} · {t('crm.finance.evidenceChain.gapCount', { count: data.gaps.length })}
            </p>
            {scope}
            {CRM_EVIDENCE_GAP_CODES.filter((code) => data.counts[code] > 0).map((code) => (
                <GapGroup
                    key={code}
                    code={code}
                    gaps={data.gaps.filter((g) => g.code === code)}
                    readAt={formatDateTime(data.now)}
                    onOpenIntent={onOpenIntent}
                />
            ))}
        </>
    );
}

type GapWire = Extract<EvidenceChainWire, { status: 'COMPLETE' }>['gaps'][number];

function GapGroup({
    code,
    gaps,
    readAt,
    onOpenIntent,
}: {
    code: CrmEvidenceGapCode;
    gaps: GapWire[];
    /** When the chain was read, printed: shown in place of an age where the gap has none. */
    readAt: string;
    onOpenIntent: (intentId: string) => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const headingId = `crm-finance-evidence-chain-${code}`;
    return (
        <section aria-labelledby={headingId} className="space-y-compact">
            <Heading level={3} id={headingId}>
                {t(`crm.finance.evidenceChain.code.${code}.title`)} ({gaps.length})
            </Heading>
            <p className="text-xs text-content-muted">{t(`crm.finance.evidenceChain.code.${code}.desc`)}</p>
            <ol className="space-y-compact">
                {gaps.map((gap) => (
                    <ShadedRow as="li" key={`${gap.intentId ?? gap.quoteId}-${gap.code}`} className="flex flex-wrap items-center gap-compact text-sm">
                        <span className="font-medium text-content-default">
                            {t('crm.finance.reference', { reference: gap.quoteReference, revision: gap.revisionNumber })}
                        </span>
                        <StatusBadge variant={INTENT_STATUS_VARIANT[gap.status as IntentStatusValue] ?? 'neutral'} size="sm">
                            {gap.intentId === null ? t('crm.finance.evidenceChain.accepted') : t(`crm.finance.status.${gap.status}`)}
                        </StatusBadge>
                        <span className="text-content-muted">
                            {gap.code === 'REVISION_NOT_RECONCILED'
                                ? t('crm.finance.evidenceChain.readAt', { time: readAt })
                                : t('crm.finance.evidenceChain.age', { days: gap.ageDays, since: formatDate(gap.since) })}
                        </span>
                        <GapDetail gap={gap} />
                        {gap.intentId === null ? (
                            <Link
                                href={href(`crm/quotes/${gap.quoteId}`)}
                                className={buttonVariants({ variant: 'ghost', size: 'sm', className: 'ms-auto' })}
                                id={`crm-finance-evidence-chain-open-${gap.code}-${gap.quoteId}`}
                            >
                                {t('crm.finance.evidenceChain.openQuote')}
                            </Link>
                        ) : (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="ms-auto"
                                onClick={() => onOpenIntent(gap.intentId!)}
                                id={`crm-finance-evidence-chain-open-${gap.code}-${gap.intentId}`}
                            >
                                {t('crm.finance.evidenceChain.openEntry')}
                            </Button>
                        )}
                    </ShadedRow>
                ))}
            </ol>
        </section>
    );
}

/** Whom it is for, how it is issued, the last thing confirmed, and what to do next: a line each. */
function GapDetail({ gap }: { gap: GapWire }) {
    const t = useCrmT();
    const issuer = gap.issuer === 'CONNECTION' && gap.issuerConnection
        ? t('crm.finance.invoice.issuerConnection', { book: gap.issuerConnection })
        : gap.issuer && t(`crm.finance.invoice.issuer.${gap.issuer}`);
    const step = t(`crm.finance.evidenceChain.next.${gap.next}`, { order: gap.orderReference ?? '' });
    return (
        <div className="min-w-0 basis-full space-y-tight break-words" data-testid="crm-finance-evidence-chain-detail">
            <p className="text-content-default">{gap.buyerName}</p>
            {gap.erpInvoices.map((i) => (
                <p key={i.documentNumber} className="text-content-default">
                    {t('crm.finance.erpInvoice.named', { number: i.documentNumber, day: i.issueDay })}
                </p>
            ))}
            {gap.intentId !== null && (
                <p className="text-xs text-content-muted">
                    {issuer && <>{t('crm.finance.evidenceChain.issuer', { issuer })} · </>}
                    {t('crm.finance.evidenceChain.last', { state: lastStateText(t, gap) })}
                </p>
            )}
            <p className="text-content-default">
                <span className="font-medium">{t('crm.finance.evidenceChain.nextLabel')}</span> {step}
                {!gap.mayAct && <> {t('crm.finance.evidenceChain.dealOwner')}</>}
            </p>
        </div>
    );
}

function lastStateText(t: ReturnType<typeof useCrmT>, { last, lastUnread }: GapWire): string {
    if (lastUnread) return t('crm.finance.evidenceChain.lastUnread');
    if (!last) return t('crm.finance.evidenceChain.lastNone');
    const words = () => {
        switch (last.kind) {
            case 'ATTEMPT':
                return t(`crm.finance.attempt.state.${last.state}`);
            case 'INVOICE':
                return t(`crm.finance.evidenceChain.${last.inReview ? 'lastInReview' : 'lastAttached'}`, { issuer: last.issuer, reference: last.reference });
            case 'BALANCE':
                return t(`crm.finance.standing.payment.${last.state}`);
            case 'FACT':
                return t(`crm.finance.fact.kind.${last.state}`);
        }
    };
    return t('crm.finance.evidenceChain.lastAt', { state: words(), date: formatDate(last.at) });
}
