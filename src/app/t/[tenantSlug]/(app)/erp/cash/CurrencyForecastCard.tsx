'use client';

/**
 * One currency of the cash forecast (Inflect Business P21): the three figures
 * kept apart, each account and box with the bank's own closing balance beside
 * the books', the days ahead, and what the days leave out on purpose. A day
 * the balance goes below zero is flagged on its row and at the top.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { daysGoingBelowZero, daysThatMove, isBelowZero, isZeroText, type CashForecastCurrency, type CashForecastWire } from '@/lib/erp/cash-ui';
import { ForecastDaysTable, ForecastHoldingsTable } from './ForecastTables';

export function CurrencyForecastCard({ forecast, currency: c }: { forecast: CashForecastWire; currency: CashForecastCurrency }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const [everyDay, setEveryDay] = useState(false);
    const money = (text: string) => bankAmountText(text, c.currency, locale);
    const whole = forecast.complete;
    const holdings = forecast.holdings.filter((h) => h.currency === c.currency);
    const moving = daysThatMove(c.days);
    const below = daysGoingBelowZero(c.days);
    const obligations = forecast.obligations.filter((o) => o.currency === c.currency);
    const salaries = forecast.salaries.totals.find((s) => s.currency === c.currency) ?? null;
    const partOf = whole ? '' : ` ${t('erp.cash.forecast.notWholeNote')}`;

    /** Money the running balance leaves out or places by rule, each with its own line. */
    const apart = (['overdue', 'disputed', 'unusedCredit', 'beyond'] as const)
        .map((key) => {
            const amounts = c[key];
            const parts = [
                ...(isZeroText(amounts.in) ? [] : [t(key === 'unusedCredit' ? 'erp.cash.forecast.creditOfCustomers' : 'erp.cash.forecast.dueIn', { amount: money(amounts.in) })]),
                ...(isZeroText(amounts.out) ? [] : [t(key === 'unusedCredit' ? 'erp.cash.forecast.creditWithSuppliers' : 'erp.cash.forecast.dueOut', { amount: money(amounts.out) })]),
                ...(key === 'beyond' && !isZeroText(c.beyond.reservedOut) ? [t('erp.cash.forecast.reservedLater', { amount: money(c.beyond.reservedOut) })] : []),
            ];
            return { key, parts };
        })
        .filter((row) => row.parts.length > 0);

    return (
        <Card className="space-y-section" id={`erp-cash-forecast-${c.currency}`}>
            <div className="space-y-default">
                <div className="flex flex-wrap items-center gap-compact">
                    <Heading level={2}>{t('erp.cash.forecast.currencyTitle', { currency: c.currency })}</Heading>
                    {!whole && <StatusBadge variant="warning">{t('erp.cash.forecast.notWhole')}</StatusBadge>}
                </div>
                <div className="grid grid-cols-1 gap-default sm:grid-cols-2 xl:grid-cols-4">
                    <KPIStat size="sm" label={t('erp.cash.forecast.actual')} value={money(c.actual)} description={t('erp.cash.forecast.actualDesc') + partOf} data-testid={`erp-cash-actual-${c.currency}`} />
                    <KPIStat size="sm" label={t('erp.cash.forecast.reserved')} value={money(c.reserved)} description={t('erp.cash.forecast.reservedDesc') + partOf} data-testid={`erp-cash-reserved-${c.currency}`} />
                    <KPIStat
                        size="sm"
                        label={t('erp.cash.forecast.available')}
                        value={money(c.available)}
                        tone={isBelowZero(c.available) ? 'critical' : undefined}
                        description={t('erp.cash.forecast.availableDesc') + partOf}
                        data-testid={`erp-cash-available-${c.currency}`}
                    />
                    <KPIStat
                        size="sm"
                        label={t('erp.cash.forecast.lowest')}
                        value={money(c.lowest.running)}
                        tone={isBelowZero(c.lowest.running) ? 'critical' : undefined}
                        description={t('erp.cash.forecast.lowestDesc', { day: formatDate(c.lowest.day) }) + partOf}
                        data-testid={`erp-cash-lowest-${c.currency}`}
                    />
                </div>
                {below.length > 0 && (
                    <InlineNotice variant="error" id={`erp-cash-below-zero-${c.currency}`}>
                        {t('erp.cash.forecast.goesBelow', { days: below.slice(0, 3).map((d) => formatDate(d)).join(', ') })}
                        {below.length > 3 && ` ${t('erp.cash.forecast.goesBelowMore', { count: below.length - 3 })}`}
                    </InlineNotice>
                )}
            </div>

            <section className="space-y-default">
                <Heading level={3}>{t('erp.cash.forecast.holdings')}</Heading>
                {holdings.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('erp.cash.forecast.noHoldingsDesc')}</p>
                ) : (
                    <>
                        <p className="text-sm text-content-muted">{t('erp.cash.forecast.holdingsDesc')}</p>
                        <ForecastHoldingsTable rows={holdings} currency={c.currency} whole={whole} />
                    </>
                )}
            </section>

            <section className="space-y-default">
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <Heading level={3}>{t('erp.cash.forecast.days')}</Heading>
                    {moving.length < c.days.length && (
                        <Button variant="secondary" size="sm" onClick={() => setEveryDay((v) => !v)} id={`erp-cash-every-day-${c.currency}`}>
                            {t(everyDay ? 'erp.cash.forecast.movingDays' : 'erp.cash.forecast.everyDay')}
                        </Button>
                    )}
                </div>
                <p className="text-sm text-content-muted">
                    {t('erp.cash.forecast.daysDesc')}
                    {!everyDay && moving.length < c.days.length && ` ${t('erp.cash.forecast.daysLeftOut')}`}
                </p>
                <ForecastDaysTable rows={everyDay ? c.days : moving} currency={c.currency} whole={whole} />
            </section>

            {apart.length > 0 && (
                <section className="space-y-default" id={`erp-cash-apart-${c.currency}`}>
                    <Heading level={3}>{t('erp.cash.forecast.apart')}</Heading>
                    <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                        {apart.map(({ key, parts }) => (
                            <div key={key} className="space-y-tight" data-testid={`erp-cash-${key}-${c.currency}`}>
                                <dt className="font-medium text-content-default">{t(`erp.cash.forecast.apartOf.${key}`)}</dt>
                                {parts.map((part) => (
                                    <dd key={part} className="tabular-nums text-content-default">
                                        {part}
                                    </dd>
                                ))}
                                <dd className="text-content-muted">{t(`erp.cash.forecast.apartDesc.${key}`)}</dd>
                            </div>
                        ))}
                    </dl>
                </section>
            )}

            {(obligations.length > 0 || salaries) && (
                <section className="space-y-default" id={`erp-cash-obligations-${c.currency}`}>
                    <Heading level={3}>{t('erp.cash.forecast.obligations')}</Heading>
                    <ul className="space-y-compact text-sm">
                        {obligations.map((o) => (
                            <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                                <span className="min-w-0 break-words text-content-default">
                                    <span className="text-content-muted">{t(`erp.cash.forecast.obligationKind.${o.kind}`)}</span>
                                    {o.label && ` · ${o.label}`} · {formatDate(o.day)}
                                </span>
                                <span className="tabular-nums text-content-emphasis">{money(o.amount)}</span>
                            </li>
                        ))}
                        {salaries && (
                            <li className="space-y-tight" data-testid={`erp-cash-salaries-${c.currency}`}>
                                <div className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                                    <span className="text-content-default">{t('erp.cash.forecast.salariesTotal')}</span>
                                    <span className="tabular-nums text-content-emphasis">{money(salaries.amount)}</span>
                                </div>
                                {forecast.salaries.withheld && <p className="text-content-muted">{t('erp.cash.forecast.salariesWithheld', { day: salaries.placedOn ? formatDate(salaries.placedOn) : '—' })}</p>}
                            </li>
                        )}
                    </ul>
                </section>
            )}
        </Card>
    );
}
