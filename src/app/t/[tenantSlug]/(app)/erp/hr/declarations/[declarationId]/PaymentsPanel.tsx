'use client';

/**
 * What a declared month owes and the amounts to pay that stand for it
 * (Inflect Business P24). An accepted filing pays nobody: every amount here is
 * proposed by one person, approved by another and paid by a payment batch.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { DeclarationPaymentsView, ProposedDeclarationPayments } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { declarationPath, declarationPaymentsPath, isZeroText, PAYMENT_OUTCOME_VARIANT } from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { useDeclarationWords } from '../use-declarations';
import { ProposePaymentsModal } from './ProposePaymentsModal';

export function PaymentsPanel({ declarationId, bookId }: { declarationId: string; bookId: string }) {
    const { t, amount } = useDeclarationWords();
    const tenantHref = useTenantHref();
    const { data, error, mutate } = useTenantSWR<DeclarationPaymentsView>(declarationPaymentsPath(declarationId), { keepPreviousData: false });
    const [proposing, setProposing] = useState(false);
    const [results, setResults] = useState<ProposedDeclarationPayments['results'] | null>(null);
    if (!data) {
        return error ? <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice> : <p role="status" className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>;
    }
    if (data.declarationId === null) return <EmptyState size="sm" title={t('erp.declarations.payments.none')} description={t('erp.declarations.payments.noneDesc')} />;
    const asked = (id: string) => tenantHref(`/erp/payments/amounts?book=${bookId}&amount=${id}`);
    const waits = data.liabilities.some((l) => l.outcome === 'TO_PROPOSE');
    const overpaid = data.liabilities.some((l) => l.outcome === 'OVERPAID');
    return (
        <div className="space-y-default" id="erp-declaration-payments">
            <p className="text-sm text-content-muted">{t('erp.declarations.payments.how')}</p>
            {data.declarationId !== declarationId && (
                <InlineNotice variant="info" id="erp-declaration-payments-newer">
                    {t('erp.declarations.payments.newer')}{' '}
                    <Link className="underline" href={tenantHref(`${declarationPath(data.declarationId)}?tab=payments`)}>
                        {t('erp.declarations.payments.seeNewer')}
                    </Link>
                </InlineNotice>
            )}
            {data.disputed && (
                <InlineNotice variant="warning" id="erp-declaration-payments-stopped">
                    {t('erp.declarations.payments.stopped')}
                </InlineNotice>
            )}
            {overpaid && (
                <InlineNotice variant="error" id="erp-declaration-payments-overpaid" title={t('erp.declarations.payments.overpaidTitle')}>
                    {t('erp.declarations.payments.overpaid')}
                </InlineNotice>
            )}
            {results && (
                <InlineNotice variant={results.some((r) => r.outcome === 'ACCOUNT_NOT_PAYABLE') ? 'warning' : 'success'} id="erp-declaration-payments-results" onDismiss={() => setResults(null)}>
                    <ul className="space-y-tight">
                        {results.map((r) => (
                            <li key={r.liability}>{t('erp.declarations.payments.resultLine', { liability: t(`erp.payroll.liability.${r.liability}`), result: t(`erp.declarations.payments.result.${r.outcome}`) })}</li>
                        ))}
                    </ul>
                </InlineNotice>
            )}
            {data.can.propose ? (
                <Button variant="secondary" size="sm" onClick={() => setProposing(true)} id="erp-declaration-payments-propose">
                    {t('erp.declarations.payments.propose.open')}
                </Button>
            ) : (
                waits && <p className="text-sm text-content-muted">{t('erp.declarations.payments.askProposer')}</p>
            )}
            {data.liabilities.map((l) => (
                <Card key={l.liability} className="space-y-default" data-testid={`owed-${l.liability}`}>
                    <div className="flex flex-wrap items-center gap-compact">
                        <Heading level={2}>{t(`erp.payroll.liability.${l.liability}`)}</Heading>
                        <StatusBadge variant={PAYMENT_OUTCOME_VARIANT[l.outcome]}>{t(`erp.declarations.payments.outcome.${l.outcome}`)}</StatusBadge>
                    </div>
                    <Facts
                        items={[
                            { label: t('erp.declarations.payments.whole'), value: amount(l.whole) },
                            { label: t('erp.declarations.payments.carried'), value: amount(l.carried) },
                            { label: t('erp.declarations.payments.paid'), value: amount(l.paid) },
                            ...(isZeroText(l.toPropose) ? [] : [{ label: t('erp.declarations.payments.toPropose'), value: amount(l.toPropose) }]),
                            ...(isZeroText(l.overpaid) ? [] : [{ label: t('erp.declarations.payments.over'), value: amount(l.overpaid) }]),
                            ...(l.dueOn ? [{ label: t('erp.declarations.payments.dueOn'), value: formatDate(l.dueOn) }] : []),
                        ]}
                    />
                    {l.obligations.length > 0 && (
                        <ul className="space-y-tight text-sm">
                            {l.obligations.map((o) => (
                                <li key={o.id} className="flex flex-wrap items-center gap-tight">
                                    <Link className="underline" href={asked(o.id)}>
                                        {t('erp.declarations.payments.obligation', { no: o.revision, amount: amount(o.amount) })}
                                    </Link>
                                    <span className="text-content-muted">{t(`erp.paymentMaster.amounts.status.${o.status}`)}</span>
                                    {l.withdrawable.some((w) => w.id === o.id) && <span className="text-content-muted">{t('erp.declarations.payments.canWithdraw')}</span>}
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>
            ))}
            {proposing && data.declarationId && (
                <ProposePaymentsModal
                    view={data}
                    declarationId={data.declarationId}
                    onClose={() => setProposing(false)}
                    onReread={() => void mutate()}
                    onDone={(body) => {
                        setProposing(false);
                        setResults((body as ProposedDeclarationPayments).results);
                        void mutate();
                    }}
                />
            )}
        </div>
    );
}
