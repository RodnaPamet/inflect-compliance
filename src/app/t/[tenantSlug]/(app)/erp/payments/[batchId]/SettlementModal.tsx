'use client';

/**
 * Tie a payment to the approved bank match that shows its money leaving
 * (Inflect Business P21.4). Matches tie themselves when only one payment
 * fits; this is for when two did. The server checks that the match paid this
 * item, from this account, after the batch left, and says what does not fit.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText, bankMatchesPath, unsignedText, type BankMatchRow } from '@/lib/erp/bank-match-ui';
import type { PaymentBatchLineWire } from '@/lib/erp/payment-ui';
import { useBankList } from '../../bank/use-bank-work';
import { StepDialog, useBatchStep, type StaleReason } from './StepDialog';

/** What the server found that does not fit, as it names it. */
export const SETTLEMENT_MISFITS = ['NOT_APPROVED', 'OTHER_ACCOUNT', 'BEFORE_RELEASE', 'OTHER_ITEM', 'AMOUNT'] as const;

export function SettlementModal({
    bookId,
    currency,
    line,
    onClose,
    onDone,
    onStale,
}: {
    bookId: string;
    currency: string;
    line: Pick<PaymentBatchLineWire, 'id' | 'version' | 'amount'>;
    onClose: () => void;
    onDone: () => void;
    onStale: (why: StaleReason) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const step = useBatchStep(onStale);
    const [matchId, setMatchId] = useState('');
    const approved = { status: 'APPROVED' };
    const list = useBankList<BankMatchRow>(bankMatchesPath(bookId, approved), (cursor) => bankMatchesPath(bookId, approved, cursor), { path: null, page: null });
    // Only money that went out can have paid somebody.
    const matches = list.items.filter((m) => m.currency === currency && m.cash.startsWith('-'));
    return (
        <StepDialog
            title={t('erp.payments.settle.title')}
            description={t('erp.payments.settle.desc', { amount: bankAmountText(line.amount, currency, locale) })}
            confirm={t('erp.payments.settle.confirm')}
            confirmId="erp-payment-settle-confirm"
            step={step}
            onClose={onClose}
            onConfirm={() => {
                if (!matchId) step.setError(t('erp.payments.settle.need'));
                else
                    void step.send(
                        `/erp/payment-instructions/${line.id}/settlement`,
                        { expectedVersion: line.version, matchId },
                        onDone,
                        (refusal) => {
                            const why = SETTLEMENT_MISFITS.find((w) => w === refusal.details?.why);
                            return refusal.reason === 'ERP_PAYMENT_SETTLEMENT_UNPROVEN' && why ? t(`erp.payments.settle.why.${why}`) : null;
                        },
                    );
            }}
        >
            {list.failed && (
                <InlineNotice variant="error" id="erp-payment-settle-failed">
                    {t('erp.payments.settle.loadFailed')}
                </InlineNotice>
            )}
            {list.loading && <p className="text-sm text-content-muted">{t('erp.payments.reading')}</p>}
            {!list.loading && !list.failed && matches.length === 0 && (
                <p className="text-sm text-content-muted" id="erp-payment-settle-none">
                    {t('erp.payments.settle.none')}
                </p>
            )}
            <RadioGroup
                value={matchId}
                onValueChange={(next) => {
                    setMatchId(next);
                    step.setError(null);
                }}
                aria-label={t('erp.payments.settle.matches')}
            >
                {matches.map((m) => (
                    <ShadedRow as="label" key={m.id} interactive selected={matchId === m.id} className="flex items-start gap-compact text-sm">
                        <RadioGroupItem value={m.id} id={`erp-payment-settle-${m.id}`} className="mt-0.5" />
                        <span className="min-w-0 space-y-tight">
                            <span className="block tabular-nums text-content-emphasis">
                                {formatDate(m.entryDay)} · {bankAmountText(unsignedText(m.cash), m.currency, locale)}
                            </span>
                            <span className="block break-words text-content-muted">{m.documents.length > 0 ? m.documents.join(', ') : t('erp.payments.noDocument')}</span>
                        </span>
                    </ShadedRow>
                ))}
            </RadioGroup>
            {list.hasMore && (
                <Button variant="secondary" size="sm" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore}>
                    {t('erp.payments.showMore')}
                </Button>
            )}
        </StepDialog>
    );
}
