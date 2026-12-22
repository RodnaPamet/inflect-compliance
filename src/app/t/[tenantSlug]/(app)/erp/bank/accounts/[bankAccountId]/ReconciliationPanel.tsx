'use client';

/**
 * How one bank account ties to its ledger account on a statement's last day
 * (Inflect Business P20.3c). The bank's closing balance less the ledger's
 * balance is a sum of named parts, read line by line; whatever they do not
 * explain is shown on its own and never folded into one of them. An account
 * kept in another currency than the book's shows what its balance is worth
 * at a rate the reader types: a figure to look at, never an entry.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { cn } from '@inflect/ui/lib/cn';
import { bankAmountText, bankReconciliationPath, ERP_BANK_STATE_VARIANT, isZeroAmount } from '@/lib/erp/bank-ui';
import { isRateText } from '@/lib/erp/ledger';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { BankReconciliationWire, BankStatementsWire } from './BankAccountClient';
import { OnlyInBooksTable, OutstandingTable } from './BankAccountTables';

export function ReconciliationPanel({ latest, statements }: { latest: BankReconciliationWire; statements: BankStatementsWire['items'] }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { account } = latest;
    const [chosen, setChosen] = useState<string | null>(null);
    const [rateText, setRateText] = useState('');
    const [rate, setRate] = useState<string | null>(null);
    const [rateError, setRateError] = useState<string | null>(null);

    const statementId = chosen === latest.statement?.id ? null : chosen;
    const own = statementId !== null || rate !== null;
    const read = useTenantSWR<BankReconciliationWire>(own ? bankReconciliationPath(account.id, { statementId, closingRate: rate }) : null);
    const shown = own ? (read.data ?? null) : latest;

    const options: ComboboxOption[] = useMemo(
        () => statements.map((s) => ({ value: s.id, label: t('erp.bank.account.days', { from: formatDate(s.periodFrom), to: formatDate(s.periodTo) }) })),
        [statements, t],
    );
    const selected = options.find((o) => o.value === (chosen ?? latest.statement?.id)) ?? null;
    const money = (text: string) => bankAmountText(text, account.currency, locale);

    function applyRate() {
        const next = rateText.trim();
        if (next && !isRateText(next)) {
            setRateError(t('erp.bank.account.rateInvalid'));
            return;
        }
        setRateError(null);
        setRate(next || null);
    }

    if (latest.state === 'NO_STATEMENT') {
        return (
            <div className="space-y-default">
                <InlineEmptyState title={t('erp.bank.account.noStatementTitle')} description={t('erp.bank.account.noStatementDesc')} />
                <p className="text-sm text-content-default" id="erp-bank-ledger-only">
                    {t('erp.bank.account.ledgerOnly', { amount: money(latest.ledgerBalance), day: formatDate(latest.asOfDay) })}
                </p>
            </div>
        );
    }

    return (
        <div className="space-y-section">
            <div className="max-w-md">
                <FormField label={t('erp.bank.account.statementPicker')}>
                    <Combobox
                        id="erp-bank-statement-picker"
                        options={options}
                        selected={selected}
                        setSelected={(o) => o && setChosen(o.value)}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            </div>
            {own && read.error ? (
                <InlineNotice variant="error" id="erp-bank-reconciliation-error">
                    {t('erp.bank.account.loadFailed')}
                </InlineNotice>
            ) : !shown ? (
                <p className="text-sm text-content-muted">{t('erp.bank.account.reading')}</p>
            ) : (
                <>
                    <Equation view={shown} money={money} />
                    {shown.gaps.length > 0 && (
                        <InlineNotice variant="warning" id="erp-bank-gaps">
                            <span className="flex flex-col gap-tight">
                                <span>{t('erp.bank.account.gapsLead')}</span>
                                {shown.gaps.map((g) => (
                                    <span key={`${g.fromDay}-${g.toDay}`}>
                                        {t('erp.bank.account.gapLine', { from: formatDate(g.fromDay), to: formatDate(g.toDay), amount: money(g.difference) })}
                                    </span>
                                ))}
                            </span>
                        </InlineNotice>
                    )}
                    {shown.exchange && (
                        <section className="space-y-default" aria-labelledby="erp-bank-exchange-heading">
                            <div className="space-y-tight">
                                <Heading level={3} id="erp-bank-exchange-heading">
                                    {t('erp.bank.account.exchangeHeading')}
                                </Heading>
                                <p className="text-sm text-content-muted">{t('erp.bank.account.exchangeBody')}</p>
                            </div>
                            <div className="flex flex-wrap items-end gap-compact">
                                <FormField
                                    label={t('erp.bank.account.rate', { currency: account.currency, bookCurrency: shown.exchange.bookCurrency ?? '' })}
                                    error={rateError ?? undefined}
                                >
                                    <Input id="erp-bank-rate" inputMode="decimal" autoComplete="off" maxLength={20} value={rateText} onChange={(e) => setRateText(e.target.value)} />
                                </FormField>
                                <Button variant="secondary" onClick={applyRate} loading={read.isLoading && rate !== null} id="erp-bank-rate-apply">
                                    {t('erp.bank.account.rateApply')}
                                </Button>
                            </div>
                            <dl className="grid gap-compact text-sm md:grid-cols-[auto_1fr]" id="erp-bank-exchange">
                                <dt className="text-content-muted">{t('erp.bank.account.bookValue')}</dt>
                                <dd className="tabular-nums">{bankAmountText(shown.exchange.bookValue, shown.exchange.bookCurrency ?? '', locale)}</dd>
                                {shown.exchange.valueAtRate !== null && (
                                    <>
                                        <dt className="text-content-muted">{t('erp.bank.account.valueAtRate', { rate: shown.exchange.closingRate ?? '' })}</dt>
                                        <dd className="tabular-nums">{bankAmountText(shown.exchange.valueAtRate, shown.exchange.bookCurrency ?? '', locale)}</dd>
                                        <dt className="text-content-muted">{t('erp.bank.account.exchangeDifference')}</dt>
                                        <dd className="font-medium tabular-nums" id="erp-bank-exchange-difference">
                                            {bankAmountText(shown.exchange.difference, shown.exchange.bookCurrency ?? '', locale)}
                                        </dd>
                                    </>
                                )}
                            </dl>
                        </section>
                    )}
                    <section className="space-y-default" aria-labelledby="erp-bank-outstanding-heading">
                        <Heading level={3} id="erp-bank-outstanding-heading">
                            {t('erp.bank.account.outstandingHeading')}
                        </Heading>
                        {shown.outstandingTruncated && (
                            <p className="text-sm text-content-muted">
                                {t('erp.bank.account.outstandingTruncated', { shown: shown.outstanding.length, count: shown.outstandingCount })}
                            </p>
                        )}
                        {shown.outstanding.length === 0 ? (
                            <p className="text-sm text-content-muted">{t('erp.bank.account.outstandingNone')}</p>
                        ) : (
                            <OutstandingTable rows={shown.outstanding} currency={account.currency} />
                        )}
                    </section>
                    <section className="space-y-default" aria-labelledby="erp-bank-only-books-heading">
                        <Heading level={3} id="erp-bank-only-books-heading">
                            {t('erp.bank.account.onlyInBooksHeading')}
                        </Heading>
                        {shown.onlyInBooks.length === 0 ? (
                            <p className="text-sm text-content-muted">{t('erp.bank.account.onlyInBooksNone')}</p>
                        ) : (
                            <OnlyInBooksTable rows={shown.onlyInBooks} currency={account.currency} />
                        )}
                    </section>
                </>
            )}
        </div>
    );
}

/** The difference and its named parts, one line each, in the order they add up. */
function Equation({ view, money }: { view: BankReconciliationWire; money: (text: string) => string }) {
    const t = useTranslations('modules');
    const parts = [
        ['startingDifference', view.explained.startingDifference],
        ['unmatched', view.explained.unmatched],
        ['onlyInBooks', view.explained.onlyInBooks],
        ['unexplained', view.unexplained],
    ] as const;
    return (
        <section className="space-y-default" aria-labelledby="erp-bank-equation-heading">
            <div className="flex flex-wrap items-center gap-compact">
                <Heading level={3} id="erp-bank-equation-heading">
                    {t('erp.bank.account.equationHeading', { day: formatDate(view.asOfDay) })}
                </Heading>
                <StatusBadge variant={ERP_BANK_STATE_VARIANT[view.state]} size="sm">
                    {t(`erp.bank.state.${view.state}`)}
                </StatusBadge>
            </div>
            <dl className="max-w-xl divide-y divide-border-subtle text-sm" id="erp-bank-equation">
                <Line label={t('erp.bank.account.bankClosing')} value={money(view.statement?.closing ?? '')} />
                <Line label={t('erp.bank.account.ledgerBalance')} value={money(view.ledgerBalance)} />
                <Line label={t('erp.bank.account.difference')} value={money(view.difference)} strong id="erp-bank-difference" />
                {parts.map(([key, text]) => (
                    <Line
                        key={key}
                        label={t(`erp.bank.account.part.${key}`)}
                        note={t(`erp.bank.account.partNote.${key}`)}
                        value={money(text)}
                        tone={key === 'unexplained' && !isZeroAmount(text) ? 'error' : undefined}
                        id={`erp-bank-part-${key}`}
                    />
                ))}
            </dl>
            {view.linesInReview > 0 && <p className="text-sm text-content-muted">{t('erp.bank.account.reviewHolds', { count: view.linesInReview })}</p>}
            {view.otherCurrencyLines > 0 && (
                <p className="text-sm text-content-muted">{t('erp.bank.account.otherCurrency', { count: view.otherCurrencyLines, currency: view.account.currency })}</p>
            )}
        </section>
    );
}

function Line({ label, note, value, strong, tone, id }: { label: string; note?: string; value: string; strong?: boolean; tone?: 'error'; id?: string }) {
    return (
        <div className="flex items-start justify-between gap-default py-2">
            <dt className={strong ? 'font-medium text-content-emphasis' : 'text-content-default'}>
                {label}
                {note && <span className="block text-xs text-content-muted">{note}</span>}
            </dt>
            <dd className={cn('whitespace-nowrap tabular-nums', strong && 'font-medium text-content-emphasis', tone === 'error' && 'text-content-error')} id={id}>
                {value}
            </dd>
        </div>
    );
}
