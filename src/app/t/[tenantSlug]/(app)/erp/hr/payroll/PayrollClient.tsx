'use client';

/**
 * Payroll for one employer at a time (Inflect Business P23).
 *
 *   Pay runs   each month's runs and corrections, newest first
 *   Year end   each person's year of income tax, and the papers made from it
 *   Rules      the statutory figures, with their sources, and who reviewed them
 *   Employer   the figures only the employer knows, proposed by one person and
 *              approved by another
 *   Accounts   where each part of a run is booked
 *
 * The employer, the view and the filters live in the URL. Nothing on these
 * screens pays anybody or files anything.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import { Combobox } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext } from '@/components/ui/filter';
import { FormField } from '@/components/ui/form-field';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { PayrollBook } from '@/app-layer/usecases/erp/hr/payroll/setup';
import { useHrT } from '../use-hr-ui';
import { buildPayRunFilters, PAYROLL_VIEWS, payrollViewOf, PAY_RUN_FILTER_KEYS, type PayrollView } from './filter-defs';
import { PayrollNav } from './PayrollNav';
import { RunsView } from './RunsView';
import { AccountsPanel } from './setup/AccountsPanel';
import { EmployerPanel } from './setup/EmployerPanel';
import { RulesPanel } from './setup/RulesPanel';
import { YearView } from './year/YearView';

interface Props {
    books: readonly PayrollBook[];
    initialBookId: string | null;
    initialView: PayrollView;
    initialFilters: Record<string, string>;
    today: string;
}

function writeUrl(key: string, value: string | null): void {
    const url = new URL(window.location.href);
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
    window.history.replaceState(window.history.state, '', url.toString());
}

export function PayrollClient(props: Props) {
    const t = useHrT();
    const tGroup = useTranslations('common.filterGroups');
    const filters = useMemo(() => buildPayRunFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), props.today.slice(0, 7)), [t, tGroup, props.today]);
    const filterCtx = useFilterContext(filters, [...PAY_RUN_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <PayrollInner {...props} filters={filters} />
        </FilterProvider>
    );
}

function PayrollInner({ books, initialBookId, initialView, today, filters }: Props & { filters: ReturnType<typeof buildPayRunFilters> }) {
    const t = useHrT();
    const [view, setView] = useState<PayrollView>(initialView);
    const [bookId, setBookId] = useState(initialBookId);
    const options = useMemo(() => books.map((b) => ({ value: b.id, label: t('erp.payroll.book.option', { code: b.code, name: b.name }) })), [books, t]);

    useEffect(() => {
        const sync = () => setView(payrollViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);

    const chooseView = useCallback((raw: string) => {
        const next = payrollViewOf(raw);
        writeUrl('view', next === 'runs' ? null : next);
        setView(next);
    }, []);

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <PageHeader title={t('erp.payroll.title')} description={t('erp.payroll.description')} data-testid="entity-list-header" />
            </ListPageShell.Header>
            {bookId === null ? (
                <ListPageShell.Body>
                    <EmptyState title={t('erp.payroll.book.missingTitle')} description={t('erp.payroll.book.missingDesc')} />
                </ListPageShell.Body>
            ) : (
                <>
                    <ListPageShell.Filters className="space-y-default">
                        <PayrollNav current="payroll" bookId={bookId} />
                        {books.length > 1 && (
                            <FormField label={t('erp.payroll.book.label')} className="max-w-md">
                                <Combobox
                                    id="erp-payroll-book"
                                    hideSearch
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    options={options}
                                    selected={options.find((o) => o.value === bookId) ?? null}
                                    setSelected={(option) => {
                                        if (!option) return;
                                        writeUrl('book', option.value);
                                        setBookId(option.value);
                                    }}
                                    caret
                                />
                            </FormField>
                        )}
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('erp.payroll.view.label')}
                            selected={view}
                            selectAction={chooseView}
                            options={PAYROLL_VIEWS.map((value) => ({ value, id: `erp-payroll-view-${value}`, label: t(`erp.payroll.view.${value}`) }))}
                        />
                    </ListPageShell.Filters>
                    {view === 'runs' && <RunsView key={bookId} bookId={bookId} filters={filters} today={today} />}
                    {view !== 'runs' && (
                        <ListPageShell.Body>
                            <div className="space-y-section md:min-h-0 md:flex-1 md:overflow-y-auto" key={bookId}>
                                {view === 'year' && <YearView bookId={bookId} today={today} />}
                                {view === 'rules' && <RulesPanel bookId={bookId} />}
                                {view === 'employer' && <EmployerPanel bookId={bookId} today={today} />}
                                {view === 'accounts' && <AccountsPanel bookId={bookId} />}
                            </div>
                        </ListPageShell.Body>
                    )}
                </>
            )}
        </ListPageShell>
    );
}
