'use client';

/**
 * The year end of one employer (Inflect Business P32.3): everybody payroll paid
 * in a year and where their settlement stands, what the employer then owes and
 * by when, and the yearly statement. Nothing here pays anybody or files anything.
 */
import { useMemo, useState } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import type { YearOverview, YearPersonRow } from '@/app-layer/usecases/erp/hr/year-end/views';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { Facts } from '../../Facts';
import { monthInText } from '../payroll-ui';
import { usePayrollWords } from '../use-payroll';
import { PERSON_STATE_VARIANT, differenceKey, waitsForMoney, YEAR_PATH, yearQuery, yearsOffered, yearToSettle } from './year-ui';
import { YearPerson } from './YearPerson';
import { YearStatements } from './YearStatements';

export function YearView({ bookId, today }: { bookId: string; today: string }) {
    const { t } = usePayrollWords();
    const [taxYear, setTaxYear] = useState(yearToSettle(today));
    const { data, error, mutate } = useTenantSWR<YearOverview>(`${YEAR_PATH}/overview?${yearQuery(bookId, taxYear)}`, { keepPreviousData: false });
    return (
        <div className="space-y-section" id="erp-year-end">
            <div className="space-y-default">
                <p className="max-w-2xl text-sm text-content-muted">{t('erp.payrollYear.intro')}</p>
                <div className="max-w-xs">
                    <ChoiceField
                        id="erp-year-end-year"
                        label={t('erp.payrollYear.year')}
                        description={t('erp.payrollYear.yearHint')}
                        options={yearsOffered(today).map((y) => ({ value: String(y), label: String(y) }))}
                        value={String(taxYear)}
                        onChange={(next) => setTaxYear(Number(next))}
                    />
                </div>
            </div>
            {!data && error && (
                <InlineNotice variant="error" id="erp-year-end-error">
                    {t('erp.hr.common.loadFailed')}
                </InlineNotice>
            )}
            {!data && !error && (
                <p className="text-sm text-content-muted" role="status">
                    {t('erp.hr.common.loading')}
                </p>
            )}
            {data && <Year key={data.taxYear} year={data} today={today} onReread={() => void mutate()} />}
        </div>
    );
}

function Year({ year, today, onReread }: { year: YearOverview; today: string; onReread: () => void }) {
    const { t } = usePayrollWords();
    const [openId, setOpenId] = useState<string | null>(null);
    const person = year.people.find((p) => p.employeeId === openId);
    return (
        <>
            {!year.rulesKnown && (
                <InlineNotice variant="warning" id="erp-year-end-no-rules" title={t('erp.payrollYear.rulesMissingTitle')}>
                    {t('erp.payrollYear.rulesMissing', { year: year.taxYear })}
                </InlineNotice>
            )}
            {year.rulesKnown && (
                <InlineNotice variant="warning" id="erp-year-end-form" title={t(year.formPublished ? 'erp.payrollYear.formUnprovenTitle' : 'erp.payrollYear.formMissingTitle')}>
                    {t(year.formPublished ? 'erp.payrollYear.formUnproven' : 'erp.payrollYear.formMissing', { year: year.taxYear })}
                </InlineNotice>
            )}
            <section className="space-y-default" aria-labelledby="erp-year-end-people-heading">
                <Heading level={2} id="erp-year-end-people-heading">
                    {t('erp.payrollYear.people.title')}
                </Heading>
                <p className="text-sm text-content-muted">
                    {t('erp.payrollYear.people.terms', { from: formatDate(year.days.papersFrom), to: formatDate(year.days.yearEnd), by: formatDate(year.days.settleBy) })}
                </p>
                <PeopleTable people={year.people} onOpen={setOpenId} />
            </section>
            <Duties year={year} />
            <YearStatements year={year} today={today} onReread={onReread} />
            {person && <YearPerson key={person.employeeId} row={person} year={year} today={today} onClose={() => setOpenId(null)} onReread={onReread} />}
        </>
    );
}

function PeopleTable({ people, onOpen }: { people: readonly YearPersonRow[]; onOpen: (employeeId: string) => void }) {
    const { t, amount } = usePayrollWords();
    const columns = useMemo(
        () =>
            createColumns<YearPersonRow>([
                {
                    id: 'name',
                    header: t('erp.payrollYear.col.name'),
                    accessorFn: (r) => r.name ?? '',
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.name ?? t('erp.hr.common.nameUnknown')}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.payrollYear.col.state'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <span className="inline-flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={PERSON_STATE_VARIANT[row.original.state]} size="sm">
                                {t(`erp.payrollYear.state.${row.original.state}`)}
                            </StatusBadge>
                            {waitsForMoney(row.original) && (
                                <StatusBadge variant="warning" size="sm">
                                    {t('erp.payrollYear.moneyWaits')}
                                </StatusBadge>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'main',
                    header: t('erp.payrollYear.col.mainEmployer'),
                    accessorFn: (r) => String(r.mainEmployer),
                    cell: ({ row }) => <span className="text-content-muted">{row.original.mainEmployer === null ? t('erp.hr.common.notSet') : t(`erp.payrollYear.main.${row.original.mainEmployer ? 'YES' : 'NO'}`)}</span>,
                },
                {
                    id: 'difference',
                    header: t('erp.payrollYear.col.difference'),
                    accessorFn: (r) => r.differenceMinor ?? 0,
                    cell: ({ row }) => {
                        const minor = row.original.differenceMinor;
                        return <span className="tabular-nums text-content-muted">{minor === null ? t('erp.hr.common.notSet') : t(`erp.payrollYear.difference.${differenceKey(minor)}`, { amount: amount(Math.abs(minor)) })}</span>;
                    },
                },
            ]),
        [t, amount],
    );
    return (
        <DataTable<YearPersonRow>
            data={[...people]}
            columns={columns}
            getRowId={(r) => r.employeeId}
            onRowClick={(row) => onOpen(row.original.employeeId)}
            selectionEnabled={false}
            data-testid="erp-year-end-people-table"
            resourceName={(plural) => t(plural ? 'erp.payrollYear.people.plural' : 'erp.payrollYear.people.singular')}
            emptyState={<EmptyState title={t('erp.payrollYear.people.emptyTitle')} description={t('erp.payrollYear.people.emptyDesc')} />}
        />
    );
}

/** What the settled people come to, by the day each thing is due. Inflect moves none of it. */
function Duties({ year }: { year: YearOverview }) {
    const { t, amount } = usePayrollWords();
    const d = year.duties;
    if (d.withholdMinor === 0 && d.refundMinor === 0) return null;
    return (
        <section className="space-y-default" aria-labelledby="erp-year-end-duties-heading" id="erp-year-end-duties">
            <Heading level={2} id="erp-year-end-duties-heading">
                {t('erp.payrollYear.duties.title')}
            </Heading>
            <InlineNotice variant="info" id="erp-year-end-duties-own">
                {t('erp.payrollYear.duties.own')}
            </InlineNotice>
            <Facts
                items={[
                    { label: t('erp.payrollYear.duties.withhold', { day: formatDate(d.settleBy) }), value: amount(d.withholdMinor), id: 'erp-year-end-withhold' },
                    { label: t('erp.payrollYear.duties.giveBack', { day: formatDate(d.settleBy) }), value: amount(d.refundMinor), id: 'erp-year-end-give-back' },
                    ...(d.declare
                        ? [{ label: t('erp.payrollYear.duties.declare', { day: formatDate(d.declare.dueOn) }), value: t('erp.payrollYear.duties.declareHow', { amount: amount(d.declare.taxMinor), code: d.declare.paymentCode, month: monthInText(d.declare.month) }), id: 'erp-year-end-declare' }]
                        : []),
                ]}
            />
            {d.refundMinor > 0 && (
                <div className="space-y-tight text-sm" id="erp-year-end-set-off">
                    <p className="text-content-default">{t('erp.payrollYear.duties.setOff')}</p>
                    <ul className="divide-y divide-border-subtle">
                        {d.setOff.map((m) => (
                            <li key={m.month} className="flex flex-wrap justify-between gap-compact py-2">
                                <span className="text-content-default">{monthInText(m.month)}</span>
                                <span className="tabular-nums text-content-muted">{t('erp.payrollYear.duties.setOffMonth', { setOff: amount(m.setOffMinor), pay: amount(m.payMinor) })}</span>
                            </li>
                        ))}
                    </ul>
                    {d.waitingMinor > 0 && <p className="text-content-muted">{t('erp.payrollYear.duties.waiting', { amount: amount(d.waitingMinor) })}</p>}
                </div>
            )}
        </section>
    );
}
