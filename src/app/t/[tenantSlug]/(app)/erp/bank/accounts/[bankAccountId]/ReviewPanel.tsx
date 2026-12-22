'use client';

/**
 * Bank lines waiting for a person (Inflect Business P20.3c). An import holds
 * a line back when it may be a transaction the account already has. The line
 * stands beside that transaction, and somebody says whether they are the same
 * one or two. Neither is counted until then, so the account stays unexplained
 * by exactly that amount. A decision is final.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { listErpBankReviewLines } from '@/app-layer/usecases/erp/bank-statements';
import { bankAmountText, bankReviewPath } from '@/lib/erp/bank-ui';
import type { Wire } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

type ReviewWire = Wire<Awaited<ReturnType<typeof listErpBankReviewLines>>>;
type ReviewRow = ReviewWire['items'][number];
type Decision = 'SAME' | 'DISTINCT';

export function ReviewPanel({ bankAccountId, canDecide, onDecided }: { bankAccountId: string; canDecide: boolean; onDecided: () => void }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const review = useTenantSWR<ReviewWire>(bankReviewPath(bankAccountId));
    const [busy, setBusy] = useState<{ id: string; decision: Decision } | null>(null);
    const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);

    async function decide(row: ReviewRow, decision: Decision) {
        setBusy({ id: row.id, decision });
        setFailure(null);
        const body = decision === 'SAME' ? { decision, movementId: row.candidate?.id } : { decision };
        const result = await erpSend(apiUrl(`/erp/bank-lines/${row.id}/decision`), body, t('erp.bank.review.failed'));
        if (!result.ok) setFailure({ id: row.id, message: result.message });
        // A line somebody else decided meanwhile leaves the list on this read.
        if (result.ok || result.status === 409) {
            await review.mutate();
            onDecided();
        }
        setBusy(null);
    }

    if (review.error) {
        return (
            <InlineNotice variant="error" id="erp-bank-review-error">
                {t('erp.bank.account.loadFailed')}
            </InlineNotice>
        );
    }
    if (!review.data) return <p className="text-sm text-content-muted">{t('erp.bank.account.reading')}</p>;
    const { items, truncated } = review.data;
    const gone = failure && !items.some((i) => i.id === failure.id) ? failure : null;
    return (
        <div className="space-y-default">
            {gone && (
                <InlineNotice variant="warning" id="erp-bank-review-gone">
                    {gone.message}
                </InlineNotice>
            )}
            {items.length === 0 ? (
                <InlineEmptyState title={t('erp.bank.review.emptyTitle')} description={t('erp.bank.review.emptyDesc')} />
            ) : (
                <>
                    <p className="text-sm text-content-muted">{t('erp.bank.review.lead')}</p>
                    <ul className="space-y-compact" id="erp-bank-review-list">
                        {items.map((row) => (
                            <ShadedRow key={row.id} as="li" padding="none" className="space-y-compact p-default">
                                <p className="text-sm font-medium text-content-emphasis">
                                    {t(row.reviewCode === 'ID_REUSED' ? 'erp.bank.review.why.ID_REUSED' : 'erp.bank.review.why.POSSIBLE_DUPLICATE')}
                                </p>
                                <div className="grid gap-default md:grid-cols-2">
                                    <Side heading={t('erp.bank.review.onStatement')} side={row} />
                                    {row.candidate ? (
                                        <Side heading={t('erp.bank.review.alreadyHeld')} side={row.candidate} />
                                    ) : (
                                        <p className="text-sm text-content-muted">{t('erp.bank.review.noCandidate')}</p>
                                    )}
                                </div>
                                {failure?.id === row.id && (
                                    <p className="text-sm text-content-error" role="alert">
                                        {failure.message}
                                    </p>
                                )}
                                {canDecide && (
                                    <div className="flex flex-wrap gap-tight">
                                        {row.candidate && (
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                onClick={() => void decide(row, 'SAME')}
                                                loading={busy?.id === row.id && busy.decision === 'SAME'}
                                                disabled={busy !== null}
                                                id={`erp-bank-review-same-${row.id}`}
                                            >
                                                {t('erp.bank.review.same')}
                                            </Button>
                                        )}
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => void decide(row, 'DISTINCT')}
                                            loading={busy?.id === row.id && busy.decision === 'DISTINCT'}
                                            disabled={busy !== null}
                                            id={`erp-bank-review-distinct-${row.id}`}
                                        >
                                            {t('erp.bank.review.distinct')}
                                        </Button>
                                    </div>
                                )}
                            </ShadedRow>
                        ))}
                    </ul>
                    {truncated && <p className="text-sm text-content-muted">{t('erp.bank.review.truncated', { count: items.length })}</p>}
                </>
            )}
        </div>
    );
}

type SideRow = Pick<ReviewRow, 'bookingDay' | 'amount' | 'currency' | 'payer' | 'payerAccountTail' | 'reference' | 'narrative' | 'externalId'>;

/** One of the two, field by field, so they can be compared line against line. */
function Side({ heading, side }: { heading: string; side: SideRow }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const facts: Array<[string, string]> = [
        [t('erp.bank.account.colDay'), formatDate(side.bookingDay)],
        [t('erp.bank.account.colAmount'), bankAmountText(side.amount, side.currency, locale)],
        [t('erp.bank.account.colWho'), [side.payer, side.payerAccountTail ? `•••• ${side.payerAccountTail}` : null].filter(Boolean).join(' ') || '—'],
        [t('erp.bank.review.reference'), side.reference ?? '—'],
        [t('erp.bank.review.bankId'), side.externalId ?? '—'],
        [t('erp.bank.review.narrative'), side.narrative ?? '—'],
    ];
    return (
        <div className="min-w-0 space-y-tight">
            <p className="text-xs text-content-muted">{heading}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-compact gap-y-1 text-sm">
                {facts.map(([label, value]) => (
                    <div key={label} className="contents">
                        <dt className="text-content-muted">{label}</dt>
                        <dd className="min-w-0 break-words text-content-default">{value}</dd>
                    </div>
                ))}
            </dl>
        </div>
    );
}
