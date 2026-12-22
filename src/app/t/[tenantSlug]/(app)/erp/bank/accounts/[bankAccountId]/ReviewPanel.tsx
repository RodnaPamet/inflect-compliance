'use client';

/**
 * Bank lines waiting for a person (Inflect Business P20.3c). An import holds
 * a line back when it may be a transaction the account already has. The line
 * stands beside every transaction it may be, and somebody says which one it
 * is, or that it is another. It is not counted until then, so the account
 * stays unexplained by exactly that amount. Saying it is another names what
 * it was compared with, so one that appears meanwhile is not counted twice.
 * An approver may take back what was taken for one transaction.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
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

export function ReviewPanel({
    bankAccountId,
    canDecide,
    canCorrect,
    onDecided,
}: {
    bankAccountId: string;
    canDecide: boolean;
    /** May take back that two were one transaction. */
    canCorrect: boolean;
    onDecided: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const review = useTenantSWR<ReviewWire>(bankReviewPath(bankAccountId));
    /** The button at work: its line, and the transaction it names. */
    const [busy, setBusy] = useState<string | null>(null);
    const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);

    async function send(id: string, key: string, path: string, body: Record<string, unknown>) {
        setBusy(key);
        setFailure(null);
        const result = await erpSend(apiUrl(path), body, t('erp.bank.review.failed'));
        if (!result.ok) setFailure({ id, message: result.message });
        // A line somebody else decided meanwhile leaves the list on this read.
        if (result.ok || result.status === 409) {
            await review.mutate();
            onDecided();
        }
        setBusy(null);
    }

    function decide(row: ReviewRow, decision: Decision, movementId?: string) {
        const body = decision === 'SAME' ? { decision, movementId } : { decision, seenMovementIds: row.candidates.map((c) => c.id) };
        return send(row.id, `${row.id}:${movementId ?? decision}`, `/erp/bank-lines/${row.id}/decision`, body);
    }

    if (review.error) {
        return (
            <InlineNotice variant="error" id="erp-bank-review-error">
                {t('erp.bank.account.loadFailed')}
            </InlineNotice>
        );
    }
    if (!review.data) return <p className="text-sm text-content-muted">{t('erp.bank.account.reading')}</p>;
    const { items, truncated, takenAsSame, duplicates } = review.data;
    const gone = failure && ![...items, ...takenAsSame, ...duplicates].some((i) => i.id === failure.id) ? failure : null;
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
                                    {row.candidates.length === 0 ? (
                                        <p className="text-sm text-content-muted">{t('erp.bank.review.candidateGoneHint')}</p>
                                    ) : (
                                        <div className="space-y-default">
                                            {row.candidates.map((c, i) => (
                                                <div key={c.id} className="space-y-tight">
                                                    <Side heading={t('erp.bank.review.alreadyHeld')} side={c} />
                                                    {canDecide && (
                                                        <Button
                                                            variant="secondary"
                                                            size="sm"
                                                            onClick={() => void decide(row, 'SAME', c.id)}
                                                            loading={busy === `${row.id}:${c.id}`}
                                                            disabled={busy !== null}
                                                            id={`erp-bank-review-same-${row.id}${i === 0 ? '' : `-${i + 1}`}`}
                                                        >
                                                            {t('erp.bank.review.same')}
                                                        </Button>
                                                    )}
                                                </div>
                                            ))}
                                            {row.moreCandidates > 0 && (
                                                <p className="text-sm text-content-muted">
                                                    {t('erp.bank.review.moreAlike', { count: row.moreCandidates })}
                                                </p>
                                            )}
                                        </div>
                                    )}
                                </div>
                                {failure?.id === row.id && <Failure message={failure.message} />}
                                {canDecide && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => void decide(row, 'DISTINCT')}
                                        loading={busy === `${row.id}:DISTINCT`}
                                        disabled={busy !== null}
                                        id={`erp-bank-review-distinct-${row.id}`}
                                    >
                                        {t(row.candidates.length > 1 ? 'erp.bank.review.distinctFromAll' : 'erp.bank.review.distinct')}
                                    </Button>
                                )}
                            </ShadedRow>
                        ))}
                    </ul>
                    {truncated && <p className="text-sm text-content-muted">{t('erp.bank.review.truncated', { count: items.length })}</p>}
                </>
            )}
            {takenAsSame.length + duplicates.length > 0 && (
                <section className="space-y-compact" id="erp-bank-review-corrections">
                    <Heading level={2}>{t('erp.bank.review.takenTitle')}</Heading>
                    <p className="text-sm text-content-muted">{t('erp.bank.review.takenLead')}</p>
                    <ul className="space-y-compact">
                        {takenAsSame.map((row) => (
                            <Taken
                                key={row.id}
                                row={row}
                                failure={failure?.id === row.id ? failure.message : null}
                                busy={busy === row.id}
                                blocked={busy !== null}
                                onApart={canCorrect ? () => void send(row.id, row.id, `/erp/bank-lines/${row.id}/separate`, {}) : null}
                            />
                        ))}
                        {duplicates.map((row) => (
                            <Taken
                                key={row.id}
                                row={row}
                                failure={failure?.id === row.id ? failure.message : null}
                                busy={busy === row.id}
                                blocked={busy !== null}
                                onApart={canCorrect ? () => void send(row.id, row.id, `/erp/bank-movements/${row.id}/duplicate`, { duplicateOfMovementId: null }) : null}
                            />
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}

function Failure({ message }: { message: string }) {
    return (
        <p className="text-sm text-content-error" role="alert">
            {message}
        </p>
    );
}

/** One taken for a transaction already held, and the way back. */
function Taken({
    row,
    failure,
    busy,
    blocked,
    onApart,
}: {
    row: SideRow & { id: string; of: SideRow | null };
    failure: string | null;
    busy: boolean;
    blocked: boolean;
    /** Absent for somebody who may not correct it. */
    onApart: (() => void) | null;
}) {
    const t = useTranslations('modules');
    return (
        <ShadedRow as="li" padding="none" className="space-y-compact p-default">
            <div className="grid gap-default md:grid-cols-2">
                <Side heading={t('erp.bank.review.onStatement')} side={row} />
                {row.of && <Side heading={t('erp.bank.review.alreadyHeld')} side={row.of} />}
            </div>
            {failure && <Failure message={failure} />}
            {onApart && (
                <Button variant="secondary" size="sm" onClick={onApart} loading={busy} disabled={blocked} id={`erp-bank-review-apart-${row.id}`}>
                    {t('erp.bank.review.apart')}
                </Button>
            )}
        </ShadedRow>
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
