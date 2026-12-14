'use client';

/**
 * One finance queue entry beside the list (Inflect Business P06.3d): the
 * accepted revision as the customer accepted it (buyer, lines, totals per
 * tax rate), how and when they accepted, how the entry, the revision and the
 * stored PDFs agree now, and its history. Hold and release are offered as the
 * server decides them (`can`); the entry is read again after each.
 *
 * The PDFs and the quote page open only for a reader who sees the deal
 * (`can.openQuote`): finance reads an entry whose account was made private
 * since, but not the private deal behind it.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { ExternalLink, Pause, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { QuoteLinesTable } from '../quotes/QuoteLinesTable';
import { formatQuoteMinor, formatQuoteMoney } from '../quotes/quote-ui';
import {
    DOCUMENT_STATE_VARIANT,
    eventReasonKey,
    INTENT_STATUS_VARIANT,
    RECONCILIATION_VARIANT,
    shortDigest,
    type IntentDetailWire,
} from './finance-ui';
import { HoldIntentModal } from './HoldIntentModal';
import { ReleaseIntentModal } from './ReleaseIntentModal';

export function IntentSheet({
    intentId,
    memberName,
    onClose,
    onChanged,
}: {
    intentId: string;
    memberName: (userId: string | null) => string | null;
    onClose: () => void;
    /** A hold or release was recorded: the list reads again. */
    onChanged: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const locale = useLocale();
    const { data, error, mutate } = useTenantSWR<IntentDetailWire>(`/crm/finance/intents/${intentId}`);
    const [dialog, setDialog] = useState<'hold' | 'release' | null>(null);

    const intent = data?.intent ?? null;
    const title = intent
        ? t('crm.finance.reference', { reference: intent.quoteReference, revision: intent.revisionNumber })
        : t('crm.finance.sheet.loading');

    const changed = () => {
        setDialog(null);
        void mutate();
        onChanged();
    };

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
                            </dl>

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

                            <p className="text-xs text-content-muted">{t('crm.finance.invoiceNote')}</p>

                            <HoldIntentModal intent={intent} open={dialog === 'hold'} onClose={() => setDialog(null)} onDone={changed} onStale={() => void mutate()} />
                            <ReleaseIntentModal intent={intent} open={dialog === 'release'} onClose={() => setDialog(null)} onDone={changed} onStale={() => void mutate()} />
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
