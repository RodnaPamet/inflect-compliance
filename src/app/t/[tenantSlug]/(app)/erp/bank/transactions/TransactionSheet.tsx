'use client';

/**
 * One bank transaction beside the list (Inflect Business P20.3): what the
 * bank said, then what it may have paid, best first, each with its evidence
 * and what it leaves open. Proposing changes nothing in the books: somebody
 * else approves the match. While one waits for that, no other suggestion is
 * offered, so the same money is not proposed twice.
 */
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import {
    bankAmountText,
    bankSuggestionsPath,
    EMPTY_HAND_FORM,
    handFormFromSuggestion,
    isZeroAmount,
    suggestionBody,
    type BankMatchAnswer,
    type BankMovementCore,
    type BankMovementRow,
    type BankSuggestionsAnswer,
    type BankSuggestionWire,
    type HandForm,
    type PartyAccountChoice,
} from '@/lib/erp/bank-match-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { bringIntoView } from '../bring-into-view';
import { HandMatchModal } from './HandMatchModal';
import { SuggestionCard, type SuggestionAct } from './SuggestionCard';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-content-muted">{label}</dt>
            <dd className="break-words text-content-default">{children}</dd>
        </div>
    );
}

export function TransactionSheet({
    transactionId,
    bookId,
    row,
    accounts,
    mayPropose,
    mayCorrect,
    onClose,
    onProposed,
}: {
    transactionId: string;
    bookId: string;
    /** The transaction as the list shows it, when it is on the pages read. */
    row: BankMovementRow | null;
    accounts: ReadonlyArray<{ id: string; name: string }>;
    mayPropose: boolean;
    /** May say that this transaction repeats another. */
    mayCorrect: boolean;
    onClose: () => void;
    /** Something of the transaction changed: the list reads itself again. */
    onProposed: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const read = useTenantSWR<BankSuggestionsAnswer>(bankSuggestionsPath(transactionId));
    const movement: BankMovementCore | null = read.data?.movement ?? row;
    const bookCurrency = read.data?.bookCurrency ?? null;
    const suggestions = read.data?.suggestions ?? [];

    const [proposedId, setProposedId] = useState<string | null>(null);
    const [sending, setSending] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [marking, setMarking] = useState<string | null>(null);
    const [rate, setRate] = useState('');
    const [hand, setHand] = useState<HandForm | null>(null);
    // One command per match proposed from this opening, kept across retries: a
    // lost answer sent again finds the match rather than proposing a second.
    const commands = useRef(new Map<string, string>());

    const waitingId = proposedId ?? row?.pendingMatchIds[0] ?? null;
    const settled = movement !== null && isZeroAmount(movement.remaining);
    const foreign = movement !== null && bookCurrency !== null && movement.currency !== bookCurrency;
    const mayAct = mayPropose && !settled;
    // Nothing of it is matched: one that is, is unmatched first.
    const untouched = movement !== null && movement.remaining === movement.amount;

    const onAccountOf = (kind: 'CUSTOMER' | 'SUPPLIER') => mayAct && suggestions.some((s) => s.onAccount && s.items[0]?.counterpartyKind === kind);
    const receivable = useTenantSWR<{ items: Array<PartyAccountChoice & { restricted: boolean }> }>(
        onAccountOf('CUSTOMER') ? `/erp/books/${bookId}/accounts?kind=POSTING&controlKind=RECEIVABLE` : null,
    );
    const payable = useTenantSWR<{ items: Array<PartyAccountChoice & { restricted: boolean }> }>(
        onAccountOf('SUPPLIER') ? `/erp/books/${bookId}/accounts?kind=POSTING&controlKind=PAYABLE` : null,
    );
    const partyAccounts = [...(receivable.data?.items ?? []), ...(payable.data?.items ?? [])].filter((a) => !a.restricted);

    function actOf(suggestion: BankSuggestionWire): SuggestionAct {
        if (!mayAct || waitingId || !movement) return null;
        if (foreign) return suggestion.kind === 'TRANSFER' ? 'propose' : suggestion.kind === 'ITEMS' ? 'complete' : null;
        return suggestionBody(suggestion, movement, bookCurrency, partyAccounts) ? 'propose' : suggestion.kind === 'ITEMS' ? 'complete' : null;
    }

    async function propose(suggestion: BankSuggestionWire, index: number) {
        if (!movement) return;
        const body = suggestionBody(suggestion, movement, bookCurrency, partyAccounts, rate);
        if (!body) {
            setError(t('erp.bankWork.transactions.need.rate'));
            return;
        }
        const key = JSON.stringify(body);
        const commandId = commands.current.get(key) ?? newErpCommandId('erp-bank-match');
        commands.current.set(key, commandId);
        setSending(index);
        setError(null);
        const result = await erpSend<BankMatchAnswer>(apiUrl(`/erp/books/${bookId}/bank-matches`), { commandId, ...body }, t('erp.bankWork.transactions.proposeFailed'));
        setSending(null);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        proposed(result.body.match.id);
    }

    /** Say this repeats another transaction: it leaves the list, counted nowhere. */
    async function markRepeat(ofId: string) {
        setMarking(ofId);
        setError(null);
        const result = await erpSend(apiUrl(`/erp/bank-movements/${transactionId}/duplicate`), { duplicateOfMovementId: ofId }, t('erp.bankWork.transactions.repeatFailed'));
        setMarking(null);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onProposed();
        onClose();
    }

    function proposed(matchId: string) {
        setHand(null);
        setProposedId(matchId);
        void read.mutate();
        onProposed();
    }

    const title = movement ? bankAmountText(movement.amount, movement.currency, locale) : t('erp.bankWork.transactions.loading');
    const description = movement ? (movement.payer ?? movement.reference ?? undefined) : undefined;
    const firstLikely = suggestions.findIndex((s) => s.certainty === 'STRONG');

    const waiting = waitingId && (
        <div key={waitingId} ref={bringIntoView}>
            <InlineNotice variant={proposedId ? 'success' : 'info'} id="erp-bank-transaction-waiting">
                {t(proposedId ? 'erp.bankWork.transactions.proposed' : 'erp.bankWork.transactions.waiting')}{' '}
                <Link href={tenantHref(`/erp/bank/matches?match=${waitingId}`)} prefetch={false} className="underline">
                    {t('erp.bankWork.transactions.openMatch')}
                </Link>
            </InlineNotice>
        </div>
    );

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-bank-transaction">
                    {!(proposedId && mayAct) && waiting}
                    {error && (
                        <div ref={bringIntoView}>
                            <InlineNotice variant="error" id="erp-bank-transaction-error">
                                {error}
                            </InlineNotice>
                        </div>
                    )}

                    {movement && (
                        <ShadedRow>
                            <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                                <Field label={t('erp.bankWork.transactions.colDay')}>{formatDate(movement.bookingDay)}</Field>
                                <Field label={t('erp.bankWork.transactions.colAccount')}>{accounts.find((a) => a.id === movement.bankAccountId)?.name ?? '—'}</Field>
                                <Field label={t('erp.bankWork.transactions.colPayer')}>
                                    {movement.payer ?? '—'}
                                    {movement.payerAccountTail && <span className="text-content-muted"> •••• {movement.payerAccountTail}</span>}
                                </Field>
                                <Field label={t('erp.bankWork.transactions.colReference')}>{movement.reference ?? '—'}</Field>
                                <Field label={t('erp.bankWork.transactions.narrative')}>{movement.narrative ?? '—'}</Field>
                                <Field label={t('erp.bankWork.transactions.colUnmatched')}>
                                    <span className="font-medium tabular-nums text-content-emphasis">{bankAmountText(movement.remaining, movement.currency, locale)}</span>
                                </Field>
                            </dl>
                        </ShadedRow>
                    )}

                    {settled ? (
                        <p className="text-sm text-content-muted">{t('erp.bankWork.transactions.settled')}</p>
                    ) : (
                        <section className="space-y-default">
                            <Heading level={2}>{t('erp.bankWork.transactions.suggestions')}</Heading>
                            {read.error ? (
                                <InlineNotice variant="info" id="erp-bank-suggestions-none">
                                    {t('erp.bankWork.transactions.suggestionsFailed')}
                                </InlineNotice>
                            ) : !read.data ? (
                                <p className="text-sm text-content-muted">{t('erp.bankWork.transactions.loading')}</p>
                            ) : suggestions.length === 0 ? (
                                <p className="text-sm text-content-muted">
                                    {t(bookCurrency === null ? 'erp.bankWork.transactions.periodMissing' : 'erp.bankWork.transactions.nothingFits')}
                                </p>
                            ) : (
                                <ul className="space-y-default">
                                    {suggestions.map((suggestion, index) => (
                                        <SuggestionCard
                                            key={`${suggestion.kind}:${suggestion.transferMovementId ?? suggestion.returnsMatchId ?? suggestion.items.map((i) => i.openItemId).join(':')}`}
                                            suggestion={suggestion}
                                            index={index}
                                            currency={bookCurrency ?? movement?.currency ?? 'EUR'}
                                            outgoing={movement?.amount.startsWith('-') ?? false}
                                            accounts={accounts}
                                            act={actOf(suggestion)}
                                            leading={index === firstLikely && actOf(suggestion) === 'propose'}
                                            rate={foreign && suggestion.kind === 'TRANSFER' ? { value: rate, onChange: setRate } : null}
                                            busy={sending === index}
                                            onAct={() => (actOf(suggestion) === 'complete' ? setHand(handFormFromSuggestion(suggestion)) : void propose(suggestion, index))}
                                        />
                                    ))}
                                </ul>
                            )}
                            {read.data?.itemsTruncated && <p className="text-xs text-content-muted">{t('erp.bankWork.transactions.itemsTruncated')}</p>}
                            {mayAct && movement && (
                                <div className="space-y-compact">
                                    {/* A match just proposed is said here: the closing dialog gives the button below its focus back, so this is in sight. */}
                                    {proposedId && waiting}
                                    <Button variant="secondary" onClick={() => setHand(EMPTY_HAND_FORM)} id="erp-bank-match-by-hand">
                                        {t('erp.bankWork.transactions.byHand')}
                                    </Button>
                                    <p className="text-xs text-content-muted">{t('erp.bankWork.transactions.secondPerson')}</p>
                                </div>
                            )}
                        </section>
                    )}
                    {mayCorrect && !waitingId && untouched && (read.data?.mayRepeat.length ?? 0) > 0 && (
                        <section className="space-y-compact" id="erp-bank-transaction-repeats">
                            <Heading level={2}>{t('erp.bankWork.transactions.repeatTitle')}</Heading>
                            <p className="text-sm text-content-muted">{t('erp.bankWork.transactions.repeatLead')}</p>
                            <ul className="space-y-compact">
                                {read.data?.mayRepeat.map((other) => (
                                    <ShadedRow key={other.id} as="li" className="flex flex-wrap items-center justify-between gap-compact text-sm">
                                        <span className="min-w-0 break-words">
                                            {[formatDate(other.bookingDay), other.payer, other.reference ?? other.externalId ?? other.narrative].filter(Boolean).join(' · ')}
                                        </span>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => void markRepeat(other.id)}
                                            loading={marking === other.id}
                                            disabled={marking !== null}
                                            id={`erp-bank-transaction-repeats-${other.id}`}
                                        >
                                            {t('erp.bankWork.transactions.repeatThis')}
                                        </Button>
                                    </ShadedRow>
                                ))}
                            </ul>
                        </section>
                    )}
                </div>
                {movement && mayAct && (
                    <HandMatchModal bookId={bookId} movement={movement} start={hand} onClose={() => setHand(null)} onDone={proposed} />
                )}
            </Sheet.Body>
        </Sheet>
    );
}
