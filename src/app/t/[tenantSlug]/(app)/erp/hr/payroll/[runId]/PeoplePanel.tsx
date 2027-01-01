'use client';

/** Everybody on a pay run, a row each: what they earn, what is withheld, what they receive (Inflect Business P23). */
import { useMemo } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import type { PayRunPerson, PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import type { PayslipTotals } from '@/lib/erp/payroll/types';
import { usePayrollWords } from '../use-payroll';

export function PeoplePanel({ run, onOpen }: { run: PayRunView; onOpen: (employmentId: string) => void }) {
    const { t, amount, difference } = usePayrollWords();
    const text = run.runKind === 'DELTA' ? difference : amount;
    const columns = useMemo(() => {
        const money = (id: string, of: (totals: PayslipTotals) => number, header: string) => ({
            id,
            header,
            accessorFn: (row: PayRunPerson) => (row.totals ? of(row.totals) : null),
            cell: ({ row }: { row: { original: PayRunPerson } }) => <span className="tabular-nums">{row.original.totals ? text(of(row.original.totals)) : t('erp.payroll.people.notCalculated')}</span>,
        });
        return createColumns<PayRunPerson>([
            {
                id: 'person',
                header: t('erp.payroll.people.person'),
                accessorFn: (row) => row.name ?? row.employmentNumber,
                cell: ({ row: { original: p } }) => (
                    <span className="flex flex-col">
                        <span className="font-medium text-content-default">{p.name ?? p.employmentNumber}</span>
                        {p.name && <span className="text-xs text-content-muted">{p.employmentNumber}</span>}
                    </span>
                ),
            },
            money('gross', (x) => x.cashGrossMinor, t('erp.payroll.total.cashGrossMinor')),
            money('withheld', (x) => x.employeeContributionsMinor + x.incomeTaxMinor + (x.voucherTaxMinor ?? 0) + x.netDeductionsMinor, t('erp.payroll.people.withheld')),
            money('net', (x) => x.netPayMinor, t('erp.payroll.total.netPayMinor')),
            money('cost', (x) => x.employerCostMinor, t('erp.payroll.total.employerCostMinor')),
            {
                id: 'state',
                header: t('erp.payroll.people.state'),
                accessorFn: (row) => (row.isolation ? 0 : row.notices.length),
                cell: ({ row: { original: p } }) =>
                    p.isolation ? (
                        <StatusBadge variant="warning" size="sm">
                            {t('erp.payroll.people.leftOut')}
                        </StatusBadge>
                    ) : p.notices.length > 0 ? (
                        <StatusBadge variant="info" size="sm">
                            {t('erp.payroll.people.notices', { count: p.notices.length })}
                        </StatusBadge>
                    ) : (
                        <span className="text-content-muted">{t('erp.payroll.people.calculated')}</span>
                    ),
            },
        ]);
    }, [t, text]);
    return (
        <DataTable<PayRunPerson>
            data={run.people}
            columns={columns}
            getRowId={(row) => row.employmentId}
            onRowClick={(row) => onOpen(row.original.employmentId)}
            selectionEnabled={false}
            data-testid="erp-payroll-people-table"
            resourceName={(plural) => t(plural ? 'erp.payroll.people.plural' : 'erp.payroll.people.singular')}
            emptyState={<EmptyState size="sm" variant="no-records" title={t('erp.payroll.people.emptyTitle')} description={t('erp.payroll.people.emptyDesc')} />}
        />
    );
}
