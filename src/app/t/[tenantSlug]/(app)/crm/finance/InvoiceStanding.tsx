'use client';

/**
 * An issued invoice's standing (Inflect Business P07.3c over P07.3b): issued,
 * delivered, what is unpaid and as of when, void and disputed, each its own
 * fact, as the server derives them. A balance shows its source and its age,
 * and reads stale when its source time is more than a day old; no balance
 * read yet says so, never as a zero. Without the amounts (`FINANCE_ONLY`) it
 * is the payment state alone, and says who sees them.
 *
 * Finance reads the balance from the book that issued the invoice, records
 * what its own books show, and records a delivery, a void or a dispute, each
 * offered as the server decides it (`can`). Its history (finance's alone)
 * keeps every reading and every fact, a corrected check and a retracted fact
 * included; a check finance recorded can be corrected while it counts, and a
 * fact retracted while it counts (of a dispute's facts, only the last).
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { FilePlus2, RefreshCw, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMinor, newQuoteCommandId } from '../quotes/quote-ui';
import {
    correctableObservationIds,
    PAYMENT_STATE_VARIANT,
    retractableFactIds,
    type BalanceResultWire,
    type FactWire,
    type ObservationWire,
    type StatusWire,
} from './finance-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

export function InvoiceStanding({
    intentId,
    status,
    linkId,
    can,
    connectionLabel,
    memberName,
    onRecordBalance,
    onCorrectBalance,
    onRecordFact,
    onRetractFact,
    onChanged,
}: {
    intentId: string;
    status: StatusWire;
    /** The invoice the standing is about: the entry's effective reference, or null before one. */
    linkId: string | null;
    can: { refreshBalance: boolean; recordBalance: boolean; recordFact: boolean };
    connectionLabel: (connectionId: string) => string;
    memberName: (userId: string | null) => string | null;
    onRecordBalance: () => void;
    onCorrectBalance: (observation: ObservationWire) => void;
    onRecordFact: () => void;
    onRetractFact: (fact: FactWire) => void;
    /** A balance was read: the sheet reads the entry again. */
    onChanged: () => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [reading, setReading] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const d = status.dimensions;
    const issued = d.issued === 'ISSUED';
    const withheld = status.amounts === 'FINANCE_ONLY';
    const history = status.history;
    const correctable = history && linkId ? correctableObservationIds(history.observations, linkId) : new Set<string>();
    const retractable = history && linkId ? retractableFactIds(history.facts, linkId) : new Set<string>();
    const money = (minor: number | null, currency: string | null) => (minor !== null && currency ? formatQuoteMinor(minor, currency, locale) : '—');

    async function refresh() {
        setReading(true);
        setNotice(null);
        const result = await crmSend<BalanceResultWire>(
            apiUrl(`/crm/finance/intents/${intentId}/balance/refresh`),
            'POST',
            { commandId: newQuoteCommandId('crm-invoice-balance-read') },
            t('crm.finance.standing.refresh.failed'),
        );
        setReading(false);
        if (!result.ok) {
            setNotice({ variant: 'error', text: result.message });
            return;
        }
        const { outcome, reason } = result.body;
        if (outcome === 'RECORDED') setNotice({ variant: 'success', text: t('crm.finance.standing.refresh.RECORDED') });
        else if (outcome === 'MISMATCH' && (reason === 'AMOUNT_MISMATCH' || reason === 'CURRENCY_MISMATCH')) {
            setNotice({ variant: 'error', text: t(`crm.finance.standing.refresh.mismatch.${reason}`) });
        } else setNotice({ variant: 'warning', text: t('crm.finance.standing.refresh.UNREADABLE') });
        onChanged();
    }

    return (
        <section aria-labelledby="crm-finance-standing-title" className="space-y-default" id="crm-finance-standing">
            <div className="flex flex-wrap items-center gap-compact">
                <Heading level={3} id="crm-finance-standing-title">
                    {t('crm.finance.standing.title')}
                </Heading>
                {can.refreshBalance && (
                    <Button
                        variant="secondary"
                        size="sm"
                        icon={<RefreshCw />}
                        onClick={() => void refresh()}
                        loading={reading}
                        disabled={reading}
                        id="crm-finance-balance-refresh"
                    >
                        {t('crm.finance.standing.refresh.action')}
                    </Button>
                )}
                {can.recordBalance && (
                    <Button variant="secondary" size="sm" icon={<Wallet />} onClick={onRecordBalance} id="crm-finance-balance-record">
                        {t('crm.finance.balance.recordAction')}
                    </Button>
                )}
                {can.recordFact && (
                    <Button variant="secondary" size="sm" icon={<FilePlus2 />} onClick={onRecordFact} id="crm-finance-fact-record">
                        {t('crm.finance.fact.recordAction')}
                    </Button>
                )}
            </div>
            {notice && (
                <InlineNotice variant={notice.variant} id="crm-finance-balance-refresh-outcome">
                    {notice.text}
                </InlineNotice>
            )}
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                <dt className="text-content-muted">{t('crm.finance.standing.issuedLabel')}</dt>
                <dd id="crm-finance-standing-issued">{t(`crm.finance.standing.issued.${d.issued}`)}</dd>
                {issued && (
                    <>
                        <dt className="text-content-muted">{t('crm.finance.standing.paymentLabel')}</dt>
                        <dd id="crm-finance-standing-payment" className="space-y-tight">
                            {d.payment.state === 'NOT_OBSERVED' ? (
                                <span className="text-content-muted">{t('crm.finance.standing.paymentNotObserved')}</span>
                            ) : (
                                <>
                                    <span className="flex flex-wrap items-center gap-compact">
                                        <StatusBadge variant={PAYMENT_STATE_VARIANT[d.payment.state]} size="sm">
                                            {t(`crm.finance.standing.payment.${d.payment.state}`)}
                                        </StatusBadge>
                                        {!withheld && (
                                            <span className="tabular-nums">
                                                {t('crm.finance.standing.balance', {
                                                    unpaid: money(d.payment.unpaidMinor, d.payment.currency),
                                                    amount: money(d.payment.amountMinor, d.payment.currency),
                                                })}
                                            </span>
                                        )}
                                        {d.payment.stale && (
                                            <StatusBadge variant="warning" size="sm" id="crm-finance-standing-stale">
                                                {t('crm.finance.standing.stale')}
                                            </StatusBadge>
                                        )}
                                    </span>
                                    <span className="block text-xs text-content-muted">
                                        {t('crm.finance.standing.asOf', {
                                            when: formatDateTime(d.payment.asOf),
                                            source: d.payment.source ? t(`crm.finance.standing.source.${d.payment.source}`) : '—',
                                        })}
                                    </span>
                                    {withheld ? (
                                        <span className="block text-xs text-content-muted" id="crm-finance-standing-withheld">
                                            {t('crm.common.financeSeesAmounts')}
                                        </span>
                                    ) : (
                                        d.payment.stale && <span className="block text-xs text-content-muted">{t('crm.finance.standing.staleHint')}</span>
                                    )}
                                </>
                            )}
                        </dd>
                        <dt className="text-content-muted">{t('crm.finance.standing.deliveryLabel')}</dt>
                        <dd id="crm-finance-standing-delivery">
                            {d.delivery.state === 'DELIVERED' && d.delivery.code
                                ? t('crm.finance.standing.delivered', {
                                      how: t(`crm.finance.fact.code.DELIVERED.${d.delivery.code}`),
                                      date: formatDate(d.delivery.occurredAt),
                                  })
                                : t('crm.finance.standing.notDelivered')}
                        </dd>
                        <dt className="text-content-muted">{t('crm.finance.standing.voidLabel')}</dt>
                        <dd id="crm-finance-standing-void">
                            {d.void.state === 'VOID' && d.void.code
                                ? t('crm.finance.standing.void', { why: t(`crm.finance.fact.code.VOIDED.${d.void.code}`), date: formatDate(d.void.occurredAt) })
                                : t('crm.finance.standing.notVoid')}
                        </dd>
                        <dt className="text-content-muted">{t('crm.finance.standing.disputeLabel')}</dt>
                        <dd id="crm-finance-standing-dispute">
                            {d.dispute.state === 'OPEN' && d.dispute.code
                                ? t('crm.finance.standing.disputeOpen', {
                                      what: t(`crm.finance.fact.code.DISPUTE_OPENED.${d.dispute.code}`),
                                      date: formatDate(d.dispute.occurredAt),
                                  })
                                : d.dispute.state === 'CLOSED' && d.dispute.code
                                  ? t('crm.finance.standing.disputeClosed', {
                                        how: t(`crm.finance.fact.code.DISPUTE_CLOSED.${d.dispute.code}`),
                                        date: formatDate(d.dispute.occurredAt),
                                    })
                                  : t('crm.finance.standing.noDispute')}
                        </dd>
                    </>
                )}
            </dl>
            {!issued && <p className="text-xs text-content-muted">{t('crm.finance.standing.beforeIssue')}</p>}

            {history && (history.observations.length > 0 || history.facts.length > 0) && (
                <div className="space-y-default" id="crm-finance-standing-history">
                    {history.observations.length > 0 && (
                        <div className="space-y-compact">
                            <p className="text-sm font-medium text-content-default">{t('crm.finance.standing.history.balances')}</p>
                            <ol className="space-y-compact" id="crm-finance-balance-history">
                                {history.observations.map((o) => (
                                    <ShadedRow as="li" key={o.id} className="space-y-tight text-sm" id={`crm-finance-balance-${o.id}`}>
                                        <div className="flex flex-wrap items-center gap-compact">
                                            <span className="font-medium text-content-default">
                                                {o.unpaidMinor === null
                                                    ? t('crm.finance.standing.history.withdrawal')
                                                    : t('crm.finance.standing.balance', {
                                                          unpaid: money(o.unpaidMinor, o.currency),
                                                          amount: money(o.amountMinor, o.currency),
                                                      })}
                                            </span>
                                            {o.correctedById && (
                                                <StatusBadge variant="neutral" size="sm">
                                                    {t('crm.finance.standing.history.corrected')}
                                                </StatusBadge>
                                            )}
                                            {can.recordBalance && correctable.has(o.id) && (
                                                <Button variant="ghost" size="sm" onClick={() => onCorrectBalance(o)} id={`crm-finance-balance-correct-${o.id}`}>
                                                    {t('crm.finance.balance.correctAction')}
                                                </Button>
                                            )}
                                        </div>
                                        <p className="text-xs text-content-muted">
                                            {o.source === 'CONNECTION_READ' && o.connectionId
                                                ? t('crm.finance.standing.history.readFrom', { book: connectionLabel(o.connectionId) })
                                                : t('crm.finance.standing.source.FINANCE_CHECK')}
                                            {o.sourceTimestamp ? ` · ${t('crm.finance.standing.history.asOf', { when: formatDateTime(o.sourceTimestamp) })}` : ''}
                                            {o.operationCount !== null ? ` · ${t('crm.finance.standing.history.operations', { count: o.operationCount })}` : ''}
                                        </p>
                                        <p className="text-xs text-content-muted">
                                            {t('crm.finance.standing.history.recorded', {
                                                when: formatDateTime(o.observedAt),
                                                who: memberName(o.recordedByUserId) ?? t('crm.common.unknownMember'),
                                            })}
                                        </p>
                                        {o.correctionCode && (
                                            <p className="text-xs text-content-muted">
                                                {t('crm.finance.standing.history.corrects', { why: t(`crm.finance.balance.correction.${o.correctionCode}`) })}
                                            </p>
                                        )}
                                        {o.note && <p className="whitespace-pre-wrap break-words text-content-default">{o.note}</p>}
                                    </ShadedRow>
                                ))}
                            </ol>
                        </div>
                    )}
                    {history.facts.length > 0 && (
                        <div className="space-y-compact">
                            <p className="text-sm font-medium text-content-default">{t('crm.finance.standing.history.facts')}</p>
                            <ol className="space-y-compact" id="crm-finance-fact-history">
                                {history.facts.map((f) => (
                                    <ShadedRow as="li" key={f.id} className="space-y-tight text-sm" id={`crm-finance-fact-${f.id}`}>
                                        <div className="flex flex-wrap items-center gap-compact">
                                            <span className="font-medium text-content-default">
                                                {t(`crm.finance.fact.kind.${f.kind}`)}: {t(`crm.finance.fact.code.${f.kind}.${f.code}`)}
                                            </span>
                                            {f.retractedById && (
                                                <StatusBadge variant="neutral" size="sm">
                                                    {t('crm.finance.standing.history.retracted')}
                                                </StatusBadge>
                                            )}
                                            {can.recordFact && retractable.has(f.id) && (
                                                <Button variant="ghost" size="sm" onClick={() => onRetractFact(f)} id={`crm-finance-fact-retract-${f.id}`}>
                                                    {t('crm.finance.fact.retractAction')}
                                                </Button>
                                            )}
                                        </div>
                                        <p className="text-xs text-content-muted">
                                            {f.occurredAt ? `${t('crm.finance.standing.history.on', { date: formatDate(f.occurredAt) })} · ` : ''}
                                            {t('crm.finance.standing.history.recorded', {
                                                when: formatDateTime(f.recordedAt),
                                                who: memberName(f.recordedByUserId) ?? t('crm.common.unknownMember'),
                                            })}
                                        </p>
                                        {f.externalReference && (
                                            <p className="text-xs text-content-muted">{t('crm.finance.standing.history.creditNote', { reference: f.externalReference })}</p>
                                        )}
                                        {f.note && <p className="whitespace-pre-wrap break-words text-content-default">{f.note}</p>}
                                    </ShadedRow>
                                ))}
                            </ol>
                        </div>
                    )}
                    {history.truncated && <p className="text-xs text-content-muted">{t('crm.finance.standing.history.truncated')}</p>}
                </div>
            )}
        </section>
    );
}
