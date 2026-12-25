'use client';

/**
 * One suggested match (Inflect Business P20.3): how sure it is, what it would
 * pay, what that leaves open, and the evidence for it in words. A person
 * proposes it as it stands, or completes it by hand when something is missing
 * (a rate, or the account money is kept on).
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { BANK_CERTAINTY_VARIANT, bankAmountText, bankSuggestionsPath, isZeroAmount, negatedText, unsignedText, type BankSuggestionsAnswer, type BankSuggestionWire } from '@/lib/erp/bank-match-ui';

export type SuggestionAct = 'propose' | 'complete' | null;

export function SuggestionCard({
    suggestion,
    index,
    currency,
    outgoing,
    accounts,
    act,
    leading,
    rate,
    busy,
    onAct,
}: {
    suggestion: BankSuggestionWire;
    index: number;
    /** The book's currency: what open items are kept in. */
    currency: string;
    /** The money left the account: what it pays is read without a minus. */
    outgoing: boolean;
    accounts: ReadonlyArray<{ id: string; name: string }>;
    /** Propose it as it stands, open it by hand, or nothing. */
    act: SuggestionAct;
    /** The one suggestion that stands out: likely, and ready to propose. */
    leading: boolean;
    /** A transfer in a foreign currency is written at this rate. */
    rate: { value: string; onChange: (next: string) => void } | null;
    busy: boolean;
    onAct: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const other = useTenantSWR<BankSuggestionsAnswer>(suggestion.transferMovementId ? bankSuggestionsPath(suggestion.transferMovementId) : null).data?.movement;
    const paid = (text: string) => (outgoing ? negatedText(text) : text);
    const party = suggestion.items[0]?.counterpartyName ?? null;

    return (
        <ShadedRow as="li" padding="none" className="space-y-default p-default" data-testid={`erp-bank-suggestion-${index}`}>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3}>
                    {suggestion.kind === 'ITEMS' ? (party ?? t('erp.bankWork.transactions.kind.ITEMS')) : t(`erp.bankWork.transactions.kind.${suggestion.kind}`)}
                </Heading>
                <StatusBadge variant={BANK_CERTAINTY_VARIANT[suggestion.certainty]} size="sm">
                    {t(`erp.bankWork.transactions.certainty.${suggestion.certainty}`)}
                </StatusBadge>
            </div>

            {suggestion.items.length > 0 && (
                <ul className="space-y-compact text-sm">
                    {suggestion.items.map((item) => (
                        <li key={item.openItemId} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                            <span className="min-w-0 break-words text-content-default">
                                {item.documentRef ?? t('erp.bankWork.transactions.noDocument')}
                                {item.dueDay && <span className="text-content-muted"> · {t('erp.bankWork.transactions.due', { day: formatDate(item.dueDay) })}</span>}
                            </span>
                            <span className="tabular-nums text-content-emphasis">
                                {t('erp.bankWork.transactions.pays', { amount: bankAmountText(paid(item.amount), currency, locale) })}
                                <span className="text-content-muted">
                                    {' · '}
                                    {isZeroAmount(item.leavesOpen)
                                        ? t('erp.bankWork.transactions.leavesNothing')
                                        : t('erp.bankWork.transactions.leavesOpen', { amount: bankAmountText(unsignedText(item.leavesOpen), currency, locale) })}
                                </span>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {suggestion.onAccount && (
                <p className="text-sm text-content-default">
                    {t('erp.bankWork.transactions.onAccount', { amount: bankAmountText(paid(suggestion.onAccount.amount), currency, locale) })}
                </p>
            )}
            {suggestion.kind === 'TRANSFER' && other && (
                <p className="text-sm text-content-default">
                    {t('erp.bankWork.transactions.transferOther', {
                        account: accounts.find((a) => a.id === other.bankAccountId)?.name ?? '—',
                        day: formatDate(other.bookingDay),
                        amount: bankAmountText(other.amount, other.currency, locale),
                    })}
                </p>
            )}
            {suggestion.returnsMatchId && (
                <p className="text-sm">
                    <Link href={tenantHref(`/erp/bank/matches?match=${suggestion.returnsMatchId}`)} prefetch={false} className="text-content-emphasis underline">
                        {t('erp.bankWork.transactions.openReturned')}
                    </Link>
                </p>
            )}

            <div className="space-y-tight text-sm">
                <p className="text-content-muted">{t('erp.bankWork.transactions.why')}</p>
                <ul className="list-disc space-y-tight pl-5 text-content-default">
                    {suggestion.reasons.map((reason) => (
                        <li key={reason}>{t(`erp.bankWork.transactions.reason.${reason}`)}</li>
                    ))}
                </ul>
            </div>

            {act && rate && (
                <FormField label={t('erp.bankWork.transactions.rate')} description={t('erp.bankWork.transactions.rateDesc', { currency })} required>
                    <Input
                        id={`erp-bank-suggestion-rate-${index}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={rate.value}
                        onChange={(e) => rate.onChange(e.target.value)}
                        maxLength={20}
                    />
                </FormField>
            )}
            {act && (
                <Button variant={leading ? 'primary' : 'secondary'} onClick={onAct} disabled={busy} loading={busy} id={`erp-bank-suggestion-act-${index}`}>
                    {act === 'propose' ? t('erp.bankWork.transactions.propose') : t('erp.bankWork.transactions.complete')}
                </Button>
            )}
        </ShadedRow>
    );
}
