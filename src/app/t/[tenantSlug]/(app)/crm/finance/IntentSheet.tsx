'use client';

/**
 * One finance queue entry beside the list (Inflect Business P06.3d): the
 * accepted revision as the customer accepted it (buyer, lines, totals per
 * tax rate), how and when they accepted, how the entry, the revision and the
 * stored PDFs agree now, and its history. Hold and release are offered as the
 * server decides them (`can`); the entry is read again after each.
 *
 * Since P07.1b it also shows the way to its invoice: the issuer it is locked
 * to, the handoff that took it (with its file), the order reference, and the
 * invoice numbers finance attached, each with its state. Attaching a number
 * and deciding one in review are offered as the server decides them
 * (`can.recordReference`, `can.decideReview`).
 *
 * Since P07.3c it also issues the invoice through an accounting connection
 * and shows what followed: each attempt and how it settled, the attempt
 * whose outcome is unknown (which finance reconciles from the book before
 * anything else can reach the entry), and the issued invoice's standing:
 * delivered, what is unpaid and as of when, void and disputed, with the
 * history behind them. Each action is offered as the server decides it
 * (`can.issue`, `can.reconcile`, `can.refreshBalance`, `can.recordBalance`,
 * `can.recordFact`).
 *
 * An invoice ERP issued for the entry while it could not take it is named above
 * them, and blocks every other one until it is settled (`can.settleErpInvoice`).
 *
 * The PDFs and the quote page open only for a reader who sees the deal
 * (`can.openQuote`): finance reads an entry whose account was made private
 * since, but not the private deal behind it.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Download, ExternalLink, Gavel, Pause, Play, Receipt, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { orderPagePath } from '../orders/order-ui';
import { QuoteLinesTable } from '../quotes/QuoteLinesTable';
import { formatQuoteMinor, formatQuoteMoney } from '../quotes/quote-ui';
import { BOOK_CONNECTIONS_PATH } from './accounting/accounting-links-ui';
import { BalanceCheckModal } from './BalanceCheckModal';
import {
    DOCUMENT_STATE_VARIANT,
    effectiveLinkOf,
    eventReasonKey,
    handoffDownloadPath,
    INTENT_STATUS_VARIANT,
    LINK_STATE_VARIANT,
    RECONCILIATION_VARIANT,
    recordableFactKinds,
    referenceInReview,
    shortDigest,
    type AttemptWire,
    type ConnectionWire,
    type ErpInvoiceWire,
    type FactWire,
    type IntentDetailWire,
    type ObservationWire,
} from './finance-ui';
import { ErpInvoiceNotices } from './ErpInvoiceNotices';
import { HoldIntentModal } from './HoldIntentModal';
import { InvoiceAttempts } from './InvoiceAttempts';
import { InvoiceFactModal } from './InvoiceFactModal';
import { InvoiceStanding } from './InvoiceStanding';
import { IssueInvoiceModal } from './IssueInvoiceModal';
import { ReconcileAttemptModal } from './ReconcileAttemptModal';
import { ReferenceModal } from './ReferenceModal';
import { ReleaseIntentModal } from './ReleaseIntentModal';
import { ReviewDecisionModal } from './ReviewDecisionModal';
import { SettleErpInvoiceModal } from './SettleErpInvoiceModal';

type Dialog = 'hold' | 'release' | 'attach' | 'review' | 'erp' | 'issue' | 'reconcile' | 'balance' | 'fact';
type Outcome = { variant: 'success' | 'warning' | 'error'; key: string };

const ISSUE_OUTCOME_VARIANT = { ISSUED: 'success', REFUSED: 'warning', NOT_SENT: 'warning', UNKNOWN: 'error' } as const;

export function IntentSheet({
    intentId,
    memberName: memberNameOf,
    onClose,
    onChanged,
    onOpenIntent,
}: {
    intentId: string;
    memberName: (userId: string | null) => string | null;
    onClose: () => void;
    /** A hold, release, reference or decision was recorded: the list reads again. */
    onChanged: () => void;
    /** Open another entry instead (the one an invoice number in review is already on). */
    onOpenIntent: (intentId: string) => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const locale = useLocale();
    const { data, error, mutate } = useTenantSWR<IntentDetailWire>(`/crm/finance/intents/${intentId}`);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [attached, setAttached] = useState<'LINKED' | 'UNCHANGED' | 'IN_REVIEW' | null>(null);
    const [outcome, setOutcome] = useState<Outcome | null>(null);
    const [reconciling, setReconciling] = useState<AttemptWire | null>(null);
    const [correcting, setCorrecting] = useState<ObservationWire | null>(null);
    const [retracting, setRetracting] = useState<FactWire | null>(null);
    const [settling, setSettling] = useState<ErpInvoiceWire | null>(null);
    // The books by name: read only when the entry has gone, or may go, through one.
    const needsBooks = !!data && (data.attempts.length > 0 || data.can.issue || data.intent.issuerConnectionId !== null);
    const books = useTenantSWR<{ connections: ConnectionWire[] }>(needsBooks ? BOOK_CONNECTIONS_PATH : null);
    const connectionLabel = (connectionId: string): string => {
        const c = books.data?.connections.find((b) => b.id === connectionId);
        return c ? c.connectionLabel : t('crm.finance.attempt.unknownBook');
    };

    // A step ERP's answer recorded is the workspace's system user's, not a member's.
    const memberName = (userId: string | null) => (isTenantSystemUserId(userId) ? t('crm.finance.automatic') : memberNameOf(userId));

    const intent = data?.intent ?? null;
    const title = intent
        ? t('crm.finance.reference', { reference: intent.quoteReference, revision: intent.revisionNumber })
        : t('crm.finance.sheet.loading');

    const changed = () => {
        setDialog(null);
        setAttached(null);
        setOutcome(null);
        void mutate();
        onChanged();
    };
    const inReview = data ? referenceInReview(data.links) : null;
    const effectiveLink = data ? effectiveLinkOf(data.links) : null;
    const factKinds = data?.status.history && effectiveLink ? recordableFactKinds(data.status.history.facts, effectiveLink.id) : [];

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={intent?.buyerName} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-finance-sheet" data-testid="crm-finance-sheet">
                    {error && !data && (
                        <InlineNotice variant="error" id="crm-finance-sheet-error">
                            {t('crm.finance.sheet.loadFailed')}
                        </InlineNotice>
                    )}
                    {!data && !error && <p className="text-sm text-content-muted">{t('crm.finance.sheet.loading')}</p>}
                    {data && intent && (
                        <>
                            <div className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={INTENT_STATUS_VARIANT[intent.status]} id="crm-finance-sheet-status">
                                    {t(`crm.finance.status.${intent.status}`)}
                                </StatusBadge>
                                {intent.holdReasonCode && (
                                    <span className="text-sm text-content-muted">{t(`crm.finance.holdReason.${intent.holdReasonCode}`)}</span>
                                )}
                                {data.can.hold && (
                                    <Button variant="secondary" size="sm" icon={<Pause />} onClick={() => setDialog('hold')} id="crm-finance-hold">
                                        {t('crm.finance.hold.action')}
                                    </Button>
                                )}
                                {data.can.release && (
                                    <Button variant="secondary" size="sm" icon={<Play />} onClick={() => setDialog('release')} id="crm-finance-release">
                                        {t('crm.finance.release.action')}
                                    </Button>
                                )}
                                {data.can.openQuote && (
                                    <Link
                                        href={href(`crm/quotes/${intent.quoteId}`)}
                                        className="text-sm font-medium text-content-info hover:underline"
                                        id="crm-finance-open-quote"
                                    >
                                        {t('crm.finance.sheet.openQuote')}
                                    </Link>
                                )}
                            </div>

                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                                <dt className="text-content-muted">{t('crm.finance.field.buyer')}</dt>
                                <dd>
                                    <span className="font-medium text-content-default">{data.revision.buyer.name}</span>
                                    {data.revision.buyer.billingAddress && (
                                        <span className="block whitespace-pre-wrap text-content-muted">{data.revision.buyer.billingAddress}</span>
                                    )}
                                </dd>
                                <dt className="text-content-muted">{t('crm.finance.field.gross')}</dt>
                                <dd className="font-semibold tabular-nums" id="crm-finance-sheet-gross">
                                    {formatQuoteMinor(intent.grossMinor, intent.currency, locale)}
                                </dd>
                                <dt className="text-content-muted">{t('crm.finance.field.offered')}</dt>
                                <dd>
                                    {t('crm.finance.sheet.offeredBy', {
                                        when: formatDateTime(intent.offeredAt),
                                        who: memberName(intent.offeredByUserId) ?? t('crm.common.unknownMember'),
                                    })}
                                </dd>
                                <dt className="text-content-muted">{t('crm.finance.field.acceptance')}</dt>
                                <dd id="crm-finance-sheet-acceptance">
                                    {data.acceptance
                                        ? t('crm.finance.sheet.accepted', {
                                              method: t(`crm.quotes.acceptanceMethod.${data.acceptance.method}`),
                                              when: formatDateTime(data.acceptance.customerAcceptedAt),
                                          })
                                        : t('crm.finance.sheet.noAcceptance')}
                                    {data.acceptance?.reference && (
                                        <span className="block text-content-muted">
                                            {t('crm.finance.sheet.customerReference', { reference: data.acceptance.reference })}
                                        </span>
                                    )}
                                </dd>
                                {data.order && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.finance.field.salesOrder')}</dt>
                                        <dd id="crm-finance-sheet-order">
                                            {data.can.openQuote ? (
                                                <Link href={href(orderPagePath(data.order.id))} className="text-content-emphasis hover:underline">
                                                    {data.order.orderReference}
                                                </Link>
                                            ) : (
                                                data.order.orderReference
                                            )}
                                            <span className="block text-content-muted">
                                                {data.order.confirmedAt
                                                    ? t('crm.finance.sheet.orderConfirmed', {
                                                          status: t(`crm.orders.status.${data.order.status}`),
                                                          when: formatDateTime(data.order.confirmedAt),
                                                      })
                                                    : t(`crm.orders.status.${data.order.status}`)}
                                            </span>
                                        </dd>
                                    </>
                                )}
                            </dl>

                            <section aria-labelledby="crm-finance-invoice-title" className="space-y-default" id="crm-finance-invoice">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <Heading level={3} id="crm-finance-invoice-title">
                                        {t('crm.finance.invoice.title')}
                                    </Heading>
                                    {data.can.recordReference && (
                                        <Button variant="secondary" size="sm" icon={<Receipt />} onClick={() => setDialog('attach')} id="crm-finance-attach">
                                            {t('crm.finance.attach.action')}
                                        </Button>
                                    )}
                                    {data.can.issue && (
                                        <Button variant="secondary" size="sm" icon={<Send />} onClick={() => setDialog('issue')} id="crm-finance-issue">
                                            {t('crm.finance.issue.action')}
                                        </Button>
                                    )}
                                    {data.can.decideReview && inReview && (
                                        <Button variant="secondary" size="sm" icon={<Gavel />} onClick={() => setDialog('review')} id="crm-finance-review">
                                            {t('crm.finance.review.action')}
                                        </Button>
                                    )}
                                </div>
                                <ErpInvoiceNotices
                                    invoices={data.erpInvoices}
                                    canSettle={data.can.settleErpInvoice}
                                    memberName={memberName}
                                    onSettle={(i) => {
                                        setSettling(i);
                                        setDialog('erp');
                                    }}
                                />
                                {attached && (
                                    <InlineNotice variant={attached === 'IN_REVIEW' ? 'warning' : 'success'} id="crm-finance-attach-outcome">
                                        {t(`crm.finance.attach.outcome.${attached}`)}
                                    </InlineNotice>
                                )}
                                {outcome && (
                                    <InlineNotice variant={outcome.variant} id="crm-finance-invoice-outcome">
                                        {t(outcome.key)}
                                    </InlineNotice>
                                )}
                                <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                                    <dt className="text-content-muted">{t('crm.finance.field.issuer')}</dt>
                                    <dd id="crm-finance-invoice-issuer">
                                        {intent.issuer === 'CONNECTION' && intent.issuerConnectionId
                                            ? t('crm.finance.invoice.issuerConnection', { book: connectionLabel(intent.issuerConnectionId) })
                                            : intent.issuer
                                              ? t(`crm.finance.invoice.issuer.${intent.issuer}`)
                                              : t('crm.finance.invoice.issuerOpen')}
                                    </dd>
                                    <dt className="text-content-muted">{t('crm.finance.field.handoff')}</dt>
                                    <dd id="crm-finance-invoice-handoff">
                                        {data.handoff ? (
                                            <span className="flex flex-wrap items-center gap-compact">
                                                <span>
                                                    {t('crm.finance.invoice.handedOff', {
                                                        reference: data.handoff.batchReference,
                                                        when: formatDateTime(data.handoff.createdAt),
                                                    })}
                                                </span>
                                                <a
                                                    href={apiUrl(handoffDownloadPath(data.handoff.batchId))}
                                                    download
                                                    className="inline-flex items-center gap-tight font-medium text-content-info hover:underline"
                                                    id="crm-finance-invoice-download"
                                                >
                                                    <Download className="size-4" aria-hidden="true" />
                                                    {t('crm.finance.handoff.download', { reference: data.handoff.batchReference })}
                                                </a>
                                            </span>
                                        ) : (
                                            t('crm.finance.invoice.notHandedOff')
                                        )}
                                    </dd>
                                    {intent.orderReference && (
                                        <>
                                            <dt className="text-content-muted">{t('crm.finance.field.orderReference')}</dt>
                                            <dd id="crm-finance-invoice-order">{intent.orderReference}</dd>
                                        </>
                                    )}
                                </dl>
                                {data.links.length === 0 ? (
                                    <p className="text-sm text-content-muted">{t('crm.finance.invoice.noReferences')}</p>
                                ) : (
                                    <ol className="space-y-compact" id="crm-finance-references">
                                        {data.links.map((l) => (
                                            <ShadedRow as="li" key={l.id} className="space-y-tight text-sm">
                                                <div className="flex flex-wrap items-center gap-compact">
                                                    <span className="font-medium text-content-default">
                                                        {t('crm.finance.invoice.number', { issuer: l.externalIssuer, reference: l.externalReference })}
                                                    </span>
                                                    <StatusBadge variant={LINK_STATE_VARIANT[l.state]} size="sm">
                                                        {t(`crm.finance.invoice.state.${l.state}`)}
                                                    </StatusBadge>
                                                </div>
                                                <p className="text-xs text-content-muted">
                                                    {t('crm.finance.invoice.recorded', {
                                                        date: formatDate(l.sourceTimestamp),
                                                        when: formatDateTime(l.recordedAt),
                                                        who: memberName(l.recordedByUserId) ?? t('crm.common.unknownMember'),
                                                    })}
                                                </p>
                                                {l.reviewReasonCode && (
                                                    <p className="text-xs text-content-muted">{t(`crm.finance.reviewReason.${l.reviewReasonCode}`)}</p>
                                                )}
                                                {l.state === 'IN_REVIEW' && data.reviewVoidedInErp && (
                                                    <p className="text-xs text-content-warning" id="crm-finance-reference-voided">
                                                        {t('crm.finance.review.voidedInErp')}
                                                    </p>
                                                )}
                                                {l.state === 'IN_REVIEW' && l.conflictingIntentId && (
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={() => onOpenIntent(l.conflictingIntentId as string)}
                                                        id={`crm-finance-reference-other-${l.id}`}
                                                    >
                                                        {t('crm.finance.invoice.openOther')}
                                                    </Button>
                                                )}
                                                {l.settledAt && (
                                                    <p className="text-xs text-content-muted">
                                                        {t('crm.finance.invoice.settled', {
                                                            when: formatDateTime(l.settledAt),
                                                            who: memberName(l.settledByUserId) ?? t('crm.common.unknownMember'),
                                                        })}
                                                        {l.settleReasonCode ? ` · ${t(`crm.finance.decisionReason.${l.settleReasonCode}`)}` : ''}
                                                    </p>
                                                )}
                                                {l.note && <p className="whitespace-pre-wrap break-words text-content-default">{l.note}</p>}
                                            </ShadedRow>
                                        ))}
                                    </ol>
                                )}
                            </section>

                            <InvoiceAttempts
                                attempts={data.attempts}
                                canReconcile={data.can.reconcile}
                                connectionLabel={connectionLabel}
                                memberName={memberName}
                                onReconcile={(a) => {
                                    setReconciling(a);
                                    setDialog('reconcile');
                                }}
                            />

                            <InvoiceStanding
                                intentId={intent.id}
                                status={data.status}
                                linkId={effectiveLink?.id ?? null}
                                can={{ refreshBalance: data.can.refreshBalance, recordBalance: data.can.recordBalance, recordFact: data.can.recordFact && factKinds.length > 0 }}
                                connectionLabel={connectionLabel}
                                memberName={memberName}
                                onRecordBalance={() => {
                                    setCorrecting(null);
                                    setDialog('balance');
                                }}
                                onCorrectBalance={(o) => {
                                    setCorrecting(o);
                                    setDialog('balance');
                                }}
                                onRecordFact={() => {
                                    setRetracting(null);
                                    setDialog('fact');
                                }}
                                onRetractFact={(f) => {
                                    setRetracting(f);
                                    setDialog('fact');
                                }}
                                onChanged={() => {
                                    void mutate();
                                    onChanged();
                                }}
                            />

                            <section aria-labelledby="crm-finance-reconciliation-title" className="space-y-default">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <Heading level={3} id="crm-finance-reconciliation-title">
                                        {t('crm.finance.reconciliation.title')}
                                    </Heading>
                                    <StatusBadge variant={RECONCILIATION_VARIANT[data.reconciliation.state]} size="sm" id="crm-finance-reconciliation-state">
                                        {t(`crm.finance.reconciliation.state.${data.reconciliation.state}`)}
                                    </StatusBadge>
                                </div>
                                {data.reconciliation.state === 'NEEDS_REVIEW' && (
                                    <InlineNotice variant="warning" id="crm-finance-reconciliation-notice">
                                        {t('crm.finance.reconciliation.needsReview')}
                                    </InlineNotice>
                                )}
                                <ul className="space-y-compact text-sm">
                                    <li>
                                        {t(`crm.finance.reconciliation.integrity.${data.reconciliation.revisionIntegrity}`)}
                                    </li>
                                    <li>
                                        {data.reconciliation.matchesRevision
                                            ? t('crm.finance.reconciliation.matches')
                                            : t('crm.finance.reconciliation.differs')}
                                    </li>
                                </ul>
                                <ol className="space-y-compact" id="crm-finance-documents">
                                    {data.reconciliation.documents.map((d) => (
                                        <ShadedRow as="li" key={d.documentId} className="flex flex-wrap items-center gap-compact text-sm">
                                            <span className="font-medium text-content-default">
                                                {t('crm.finance.reconciliation.document', { language: t(`crm.quotes.locale.${d.locale.toLowerCase()}`) })}
                                            </span>
                                            <StatusBadge variant={DOCUMENT_STATE_VARIANT[d.state]} size="sm">
                                                {t(`crm.finance.reconciliation.documentState.${d.state}`)}
                                            </StatusBadge>
                                            <code className="text-xs text-content-muted" title={d.sha256}>
                                                {shortDigest(d.sha256)}
                                            </code>
                                            {data.can.openQuote && d.state === 'MATCH' && (
                                                <a
                                                    href={apiUrl(`/crm/quote-revisions/${intent.revisionId}/document?locale=${d.locale.toLowerCase()}`)}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-tight font-medium text-content-info hover:underline"
                                                    id={`crm-finance-pdf-${d.locale.toLowerCase()}`}
                                                >
                                                    <ExternalLink className="size-4" aria-hidden="true" />
                                                    {t('crm.finance.reconciliation.openPdf')}
                                                </a>
                                            )}
                                        </ShadedRow>
                                    ))}
                                </ol>
                                {!data.can.openQuote && <p className="text-xs text-content-muted">{t('crm.finance.sheet.privateNote')}</p>}
                            </section>

                            <section aria-labelledby="crm-finance-lines-title" className="space-y-default">
                                <Heading level={3} id="crm-finance-lines-title">
                                    {t('crm.quotes.form.lines')}
                                </Heading>
                                <QuoteLinesTable lines={data.revision.lines} currency={data.revision.currency} />
                                <dl className="ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" id="crm-finance-totals">
                                    <dt className="text-content-muted">{t('crm.quotes.total.net')}</dt>
                                    <dd className="text-right tabular-nums">{formatQuoteMoney(data.revision.net, data.revision.currency, locale)}</dd>
                                    {data.revision.taxBreakdown.map((b) => (
                                        <div key={b.taxRateBp} className="contents">
                                            <dt className="text-content-muted">{t('crm.quotes.total.taxAt', { rate: b.taxRatePercent })}</dt>
                                            <dd className="text-right tabular-nums">{formatQuoteMoney(b.tax, data.revision.currency, locale)}</dd>
                                        </div>
                                    ))}
                                    <dt className="font-medium text-content-default">{t('crm.quotes.total.gross')}</dt>
                                    <dd className="text-right font-semibold tabular-nums">{formatQuoteMoney(data.revision.gross, data.revision.currency, locale)}</dd>
                                </dl>
                            </section>

                            <section aria-labelledby="crm-finance-history-title" className="space-y-default">
                                <Heading level={3} id="crm-finance-history-title">
                                    {t('crm.finance.history.title')}
                                </Heading>
                                <ol className="space-y-compact" id="crm-finance-history">
                                    {[...data.events].reverse().map((e) => {
                                        const reasonKey = eventReasonKey(e.kind, e.reasonCode);
                                        return (
                                            <ShadedRow as="li" key={e.id} className="space-y-tight text-sm">
                                                <p className="font-medium text-content-default">{t(`crm.finance.history.kind.${e.kind}`)}</p>
                                                <p className="text-xs text-content-muted">
                                                    {formatDateTime(e.createdAt)} · {memberName(e.actorUserId) ?? t('crm.common.unknownMember')}
                                                </p>
                                                {reasonKey && <p className="text-xs text-content-muted">{t(reasonKey)}</p>}
                                                {e.note && <p className="whitespace-pre-wrap break-words text-content-default">{e.note}</p>}
                                            </ShadedRow>
                                        );
                                    })}
                                </ol>
                            </section>

                            <p className="text-xs text-content-muted">{t('crm.finance.issueNote')}</p>

                            <HoldIntentModal intent={intent} open={dialog === 'hold'} onClose={() => setDialog(null)} onDone={changed} onStale={() => void mutate()} />
                            <ReleaseIntentModal intent={intent} open={dialog === 'release'} onClose={() => setDialog(null)} onDone={changed} onStale={() => void mutate()} />
                            <ReferenceModal
                                intent={intent}
                                open={dialog === 'attach'}
                                onClose={() => setDialog(null)}
                                onDone={(outcome) => {
                                    changed();
                                    setAttached(outcome);
                                }}
                                onStale={() => void mutate()}
                            />
                            <IssueInvoiceModal
                                intent={intent}
                                connections={books.data?.connections ?? null}
                                open={dialog === 'issue'}
                                onClose={() => setDialog(null)}
                                onDone={(o) => {
                                    changed();
                                    setOutcome({ variant: ISSUE_OUTCOME_VARIANT[o], key: `crm.finance.issue.outcome.${o}` });
                                }}
                                onStale={() => void mutate()}
                            />
                            {reconciling && (
                                <ReconcileAttemptModal
                                    intentId={intent.id}
                                    attempt={reconciling}
                                    connectionLabel={connectionLabel(reconciling.connectionId)}
                                    open={dialog === 'reconcile'}
                                    onClose={() => setDialog(null)}
                                    onDone={(o) => {
                                        changed();
                                        setOutcome({ variant: 'success', key: `crm.finance.reconcile.outcome.${o}` });
                                    }}
                                    onStale={() => {
                                        setDialog(null);
                                        void mutate();
                                    }}
                                    onOpenIntent={onOpenIntent}
                                />
                            )}
                            <BalanceCheckModal intent={intent} corrects={correcting} open={dialog === 'balance'} onClose={() => setDialog(null)} onDone={changed} />
                            <InvoiceFactModal
                                intentId={intent.id}
                                kinds={factKinds}
                                retracts={retracting}
                                open={dialog === 'fact'}
                                onClose={() => setDialog(null)}
                                onDone={changed}
                            />
                            {settling && (
                                <SettleErpInvoiceModal
                                    intent={intent}
                                    invoice={data.erpInvoices.find((i) => i.id === settling.id) ?? settling}
                                    open={dialog === 'erp'}
                                    onClose={() => setDialog(null)}
                                    onDone={changed}
                                    onStale={() => void mutate()}
                                />
                            )}
                            {inReview && (
                                <ReviewDecisionModal
                                    intent={intent}
                                    link={inReview}
                                    voided={data.reviewVoidedInErp}
                                    open={dialog === 'review'}
                                    onClose={() => setDialog(null)}
                                    onDone={changed}
                                    onStale={() => void mutate()}
                                />
                            )}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
