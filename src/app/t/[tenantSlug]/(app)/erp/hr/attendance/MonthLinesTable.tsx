'use client';

/** The hours and days one month hands over to payroll, a row per person and code. */
import { useMemo } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { createColumns, DataTable } from '@/components/ui/table';
import type { MonthLineView } from '@/lib/erp/hr/wire';
import { payCodeKey } from '../_time/time-ui';
import { useDurationText, useHrTimeT } from '../_time/use-hr-time';

export function MonthLinesTable({ lines }: { lines: MonthLineView[] }) {
    const t = useHrTimeT();
    const duration = useDurationText();
    const columns = useMemo(
        () =>
            createColumns<MonthLineView>([
                {
                    id: 'person',
                    header: t('erp.hrTime.field.person'),
                    accessorFn: (row) => row.employeeName ?? row.employmentNumber,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{row.original.employeeName ?? row.original.employmentNumber}</span>
                            {row.original.employeeName && <span className="text-xs text-content-muted">{row.original.employmentNumber}</span>}
                        </span>
                    ),
                },
                { id: 'payCode', header: t('erp.hrTime.field.payCode'), accessorFn: (row) => t(payCodeKey(row.payCode)) },
                {
                    id: 'hours',
                    header: t('erp.hrTime.field.hours'),
                    accessorFn: (row) => row.minutes,
                    cell: ({ row }) => <span className="tabular-nums">{duration(row.original.minutes)}</span>,
                },
                {
                    id: 'days',
                    header: t('erp.hrTime.field.days'),
                    accessorFn: (row) => row.days,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.days}</span>,
                },
                {
                    id: 'change',
                    header: t('erp.hrTime.field.change'),
                    accessorFn: (row) => row.adjustedMinutes,
                    cell: ({ row }) => {
                        const { adjustedMinutes, adjustedDays } = row.original;
                        if (adjustedMinutes === 0 && adjustedDays === 0) return <span className="text-content-muted">{t('erp.hrTime.common.none')}</span>;
                        const sign = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '');
                        return (
                            <span className="tabular-nums">
                                {t('erp.hrTime.month.changeValue', {
                                    hours: `${sign(adjustedMinutes)}${duration(Math.abs(adjustedMinutes))}`,
                                    days: `${sign(adjustedDays)}${Math.abs(adjustedDays)}`,
                                })}
                            </span>
                        );
                    },
                },
            ]),
        [t, duration],
    );
    return (
        <DataTable<MonthLineView>
            data={lines}
            columns={columns}
            getRowId={(row) => `${row.employmentId}-${row.payCode}`}
            selectionEnabled={false}
            data-testid="hr-month-lines-table"
            resourceName={(plural) => t(plural ? 'erp.hrTime.month.linePlural' : 'erp.hrTime.month.lineSingular')}
            emptyState={
                <EmptyState size="sm" variant="no-records" title={t('erp.hrTime.month.noLines')} description={t('erp.hrTime.month.noLinesHint')} />
            }
        />
    );
}
