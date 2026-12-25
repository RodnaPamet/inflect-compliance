'use client';

/**
 * The cash forecast of one ERP book (Inflect Business P21). Three figures are
 * kept apart for every bank account and cash box: what the books say is
 * there, what payments on their way already take, and what is left. The days
 * ahead then add what customers and suppliers are due to pay and be paid.
 * Every figure is the server's, in its own currency: nothing is added across
 * currencies or converted. A forecast that could not read everything says so
 * beside every balance.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MoneyBills2 } from '@inflect/ui/components/ui/icons/glyphs/money-bills2';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    CASH_FORECAST_HORIZONS,
    cashForecastPath,
    cashForecastSearch,
    euroFirst,
    type CashBookOption,
    type CashForecastQuery,
    type CashForecastWire,
} from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CashNav } from './CashNav';
import { CurrencyForecastCard } from './CurrencyForecastCard';

interface Props {
    books: Array<Omit<CashBookOption, 'canPrepare'>>;
    initialQuery: CashForecastQuery | null;
    initial: CashForecastWire | null;
    /** The API path the server read `initial` with. */
    initialPath: string | null;
}

export function CashForecastClient({ books, initialQuery, initial, initialPath }: Props) {
    const t = useTranslations('modules');
    const [query, setQuery] = useState(initialQuery);
    const path = query ? cashForecastPath(query.bookId, query) : null;
    const read = useTenantSWR<CashForecastWire>(path, { fallbackData: path !== null && path === initialPath && initial ? initial : undefined });
    const forecast = read.data ?? null;
    const today = books.find((b) => b.id === query?.bookId)?.today ?? '';

    const change = useCallback((next: CashForecastQuery) => {
        setQuery(next);
        const url = new URL(window.location.href);
        url.search = cashForecastSearch(next);
        window.history.replaceState(window.history.state, '', url.toString());
    }, []);

    const bookOptions = useMemo<ComboboxOption[]>(() => books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })), [books]);
    const days = query?.days ?? 0;
    const horizonOptions = useMemo<ComboboxOption[]>(
        () => [...new Set<number>([...CASH_FORECAST_HORIZONS, days])].filter((n) => n > 0).sort((a, b) => a - b).map((n) => ({ value: String(n), label: t('erp.cash.forecast.horizonDays', { count: n }) })),
        [days, t],
    );

    return (
        <DashboardLayout
            data-testid="erp-cash-forecast"
            header={{
                title: t('erp.cash.forecast.title'),
                description: t('erp.cash.forecast.description'),
                meta: forecast ? (
                    <span className="text-sm text-content-muted" id="erp-cash-forecast-period">
                        {t('erp.cash.forecast.period', { from: formatDate(forecast.asOf), to: formatDate(forecast.throughDay) })}
                    </span>
                ) : undefined,
            }}
        >
            <CashNav current="forecast" bookId={query?.bookId ?? null} />
            {query && (
                <Card density="compact" id="erp-cash-forecast-filters">
                    <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                        <FormField label={t('erp.cash.common.book')}>
                            <Combobox
                                hideSearch
                                id="erp-cash-forecast-book"
                                options={bookOptions}
                                selected={bookOptions.find((o) => o.value === query.bookId) ?? null}
                                setSelected={(o) => o && change({ ...query, bookId: o.value, asOf: null })}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        <FormField label={t('erp.cash.forecast.asOf')} description={t('erp.cash.forecast.asOfDesc')}>
                            <DatePicker
                                id="erp-cash-forecast-as-of"
                                className="w-full"
                                align="start"
                                value={parseYMD(query.asOf ?? today)}
                                onChange={(next) => {
                                    const day = toYMD(next);
                                    change({ ...query, asOf: day && day < today ? day : null });
                                }}
                                disabledDays={parseYMD(today) ? { after: parseYMD(today) as Date } : undefined}
                            />
                        </FormField>
                        <FormField label={t('erp.cash.forecast.horizon')}>
                            <Combobox
                                hideSearch
                                id="erp-cash-forecast-days"
                                options={horizonOptions}
                                selected={horizonOptions.find((o) => o.value === String(query.days)) ?? null}
                                setSelected={(o) => o && change({ ...query, days: Number(o.value) })}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    </div>
                </Card>
            )}
            {read.error && (
                <InlineNotice variant="error" id="erp-cash-forecast-error">
                    {t('erp.cash.forecast.loadFailed')}
                </InlineNotice>
            )}
            {!query && <EmptyState icon={MoneyBills2} title={t('erp.cash.common.noBooks')} description={t('erp.cash.common.noBooksDesc')} />}
            {query && !forecast && !read.error && <p className="text-sm text-content-muted">{t('erp.cash.common.loading')}</p>}
            {forecast && !forecast.complete && (
                <InlineNotice variant="warning" id="erp-cash-forecast-incomplete" title={t('erp.cash.forecast.incompleteTitle')}>
                    <ul className="list-disc space-y-tight pl-5">
                        {forecast.gaps.map((gap) => (
                            <li key={gap}>{t(`erp.cash.forecast.gap.${gap}`)}</li>
                        ))}
                    </ul>
                    <p className="pt-tight">{t('erp.cash.forecast.incompleteDesc')}</p>
                </InlineNotice>
            )}
            {forecast && forecast.currencies.length === 0 && (
                <EmptyState icon={MoneyBills2} title={t('erp.cash.forecast.emptyTitle')} description={t('erp.cash.forecast.emptyDesc')} />
            )}
            {forecast && euroFirst(forecast.currencies).map((c) => <CurrencyForecastCard key={c.currency} forecast={forecast} currency={c} />)}
        </DashboardLayout>
    );
}
