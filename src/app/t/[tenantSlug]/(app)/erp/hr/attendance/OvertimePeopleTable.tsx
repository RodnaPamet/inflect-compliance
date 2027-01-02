'use client';

/** What each person used of every limit in a month, and whether somebody still has to answer for it (Inflect Business P32.3). */
import { useMemo } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { OVERTIME_LIMITS } from '@/lib/erp/hr/labour-limits';
import type { OvertimePersonView } from '@/lib/erp/hr/labour-wire';
import { useDurationText, useHrTimeT } from '../_time/use-hr-time';

export type OvertimeStanding = 'within' | 'answered' | 'waiting' | 'shown';
const STANDING_VARIANT: Readonly<Record<OvertimeStanding, StatusBadgeVariant>> = { within: 'success', answered: 'info', waiting: 'warning', shown: 'neutral' };

/** `shown` is a finding of a month nobody is asked to answer for. */
export function overtimeStandingOf(person: OvertimePersonView, enforced: boolean): OvertimeStanding {
    if (person.findings.length === 0) return 'within';
    if (person.acknowledgement?.current) return 'answered';
    return enforced ? 'waiting' : 'shown';
}

export function OvertimePeopleTable({ people, enforced, onOpen }: { people: readonly OvertimePersonView[]; enforced: boolean; onOpen: (employmentId: string) => void }) {
    const t = useHrTimeT();
    const duration = useDurationText();
    const columns = useMemo(() => {
        const used = (id: string, minutes: (p: OvertimePersonView) => number, limit: (p: OvertimePersonView) => number) => ({
            id,
            header: t(`erp.labourLimits.use.${id}`),
            accessorFn: minutes,
            cell: ({ row }: { row: { original: OvertimePersonView } }) => {
                const over = minutes(row.original) > limit(row.original);
                return (
                    <span className={over ? 'font-medium tabular-nums text-content-error' : 'tabular-nums'}>
                        {t('erp.labourLimits.use.of', { used: duration(minutes(row.original)), limit: duration(limit(row.original)) })}
                    </span>
                );
            },
        });
        return createColumns<OvertimePersonView>([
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
            {
                id: 'standing',
                header: t('erp.hrTime.field.status'),
                accessorFn: (row) => overtimeStandingOf(row, enforced),
                cell: ({ row }) => {
                    const standing = overtimeStandingOf(row.original, enforced);
                    return (
                        <StatusBadge variant={STANDING_VARIANT[standing]} size="sm">
                            {t(`erp.labourLimits.standing.${standing}`)}
                        </StatusBadge>
                    );
                },
            },
            used('month', (p) => p.use.monthMinutes, () => OVERTIME_LIMITS.MONTH),
            used('night', (p) => p.use.monthNightMinutes, () => OVERTIME_LIMITS.MONTH_NIGHT),
            used('week', (p) => p.use.weekMinutes, () => OVERTIME_LIMITS.WEEK),
            used('twoDays', (p) => p.use.twoDaysMinutes, () => OVERTIME_LIMITS.TWO_DAYS),
            used('year', (p) => p.use.yearMinutes, (p) => p.use.yearLimitMinutes),
        ]);
    }, [t, duration, enforced]);
    return (
        <DataTable<OvertimePersonView>
            data={[...people]}
            columns={columns}
            getRowId={(row) => row.employmentId}
            onRowClick={(row) => onOpen(row.original.employmentId)}
            selectionEnabled={false}
            data-testid="hr-overtime-table"
            resourceName={(plural) => t(plural ? 'erp.labourLimits.personPlural' : 'erp.labourLimits.personSingular')}
            emptyState={<EmptyState size="sm" variant="no-records" title={t('erp.labourLimits.none')} description={t('erp.labourLimits.noneHint')} />}
        />
    );
}
