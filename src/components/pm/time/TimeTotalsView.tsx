'use client';

/**
 * Time totals (Islestone module A20c; Islestone's
 * `components/time/TimeTotalsView.tsx`, sub-phase 3.4d, same licensor; its
 * owner decisions 266 and 274): finished time over a window of dates, added up
 * by project, person, item or week, with a project, a person and billable or
 * not to narrow it. Money only where the server sends it (`viewer.rates`): an
 * amount column, and the time with no rate beside it; nothing here asks a role
 * or a key.
 */
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { formatMinorAmount } from '@/lib/pm/time/money';
import type { TimeAffordances } from '@/lib/pm/time/timesheets';
import { TIME_TOTALS_GROUPS, type TimeTotalsFilter, type TimeTotalsGroup, type TimeTotalsGroupBy, type TimeTotalsSubject } from '@/lib/pm/time/totals';
import { addDays } from '@/lib/pm/time/week';
import { formatDateRange } from '@inflect/ui/lib/format-date';

import { TimeTabs } from './TimeTabs';
import { timeRefusal } from './use-time';
import { useTimeTotals } from './use-timesheets';

export interface TimeTotalsProject {
    id: string;
    name: string;
    keyPrefix: string;
}

const ALL = '';
const BILLABLE = ['all', 'billable', 'nonBillable'] as const;

/** What a group is of, in words. */
function useSubjectLabel(): (subject: TimeTotalsSubject) => string {
    const tSubject = useTranslations('modules.pm.time');
    return (s) => {
        switch (s.kind) {
            case 'project': {
                const name = `${s.keyPrefix} ${s.name}`;
                return s.deleted ? tSubject('totals.deletedProject', { name }) : name;
            }
            case 'person':
                return s.name ?? tSubject('panel.someone');
            case 'item':
                return s.item.kind === 'visible' ? `${s.item.key} ${s.item.title}` : s.item.kind === 'deleted' ? tSubject('deletedItem') : tSubject('hiddenItem');
            case 'week':
                return formatDateRange(s.weekStart, addDays(s.weekStart, 6));
        }
    };
}

export function TimeTotalsView({
    affordances,
    today,
    projects,
    back,
}: {
    affordances: TimeAffordances;
    today: string;
    projects: TimeTotalsProject[];
    back?: PageHeaderBack;
}) {
    const t = useTranslations('modules.pm.time.totals');
    const locale = useLocale();
    const duration = useDurationText();
    const label = useSubjectLabel();
    const { members } = useMembers();
    // The month so far.
    const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
    const [to, setTo] = useState(today);
    const [projectId, setProjectId] = useState(ALL);
    const [userId, setUserId] = useState(ALL);
    const [billable, setBillable] = useState<(typeof BILLABLE)[number]>('all');
    const [groupBy, setGroupBy] = useState<TimeTotalsGroupBy>('project');

    const filter = useMemo<TimeTotalsFilter>(
        () => ({ from, to, ...(projectId ? { projectId } : {}), ...(userId ? { userId } : {}), ...(billable === 'all' ? {} : { billable: billable === 'billable' }) }),
        [from, to, projectId, userId, billable],
    );
    const { data: read, error, isLoading } = useTimeTotals(filter, groupBy);
    // A refused window shows its reason, never the last window's figures under these dates.
    const data = error ? undefined : read;
    const rates = data?.viewer.rates === true;
    const currency = data?.currency ?? null;
    const money = (minor: number | null) => (minor === null || currency === null ? '' : formatMinorAmount(minor, currency, locale));

    const columns = createColumns<TimeTotalsGroup>([
        { id: 'group', header: t(`groupByOption.${groupBy}`), cell: ({ row }) => <span className="text-content-emphasis">{label(row.original.subject)}</span> },
        { id: 'minutes', header: t('col.time'), cell: ({ row }) => <span className="tabular-nums">{duration(row.original.minutes)}</span> },
        { id: 'billable', header: t('col.billable'), cell: ({ row }) => <span className="tabular-nums">{duration(row.original.billableMinutes)}</span> },
        { id: 'entries', header: t('col.entries'), cell: ({ row }) => <span className="tabular-nums">{row.original.entries}</span> },
        ...(rates
            ? [
                  {
                      id: 'amount',
                      header: currency ? t('col.amountIn', { currency }) : t('col.amount'),
                      cell: ({ row }: { row: { original: TimeTotalsGroup } }) => (
                          <span className="tabular-nums">
                              {money(row.original.amountMinor)}
                              {(row.original.noRateMinutes ?? 0) > 0 && <span className="ml-1 text-xs text-content-muted">{t('noRatePart', { time: duration(row.original.noRateMinutes ?? 0) })}</span>}
                          </span>
                      ),
                  },
              ]
            : []),
    ]);

    const projectOptions: ComboboxOption[] = [{ value: ALL, label: t('allProjects') }, ...projects.map((p) => ({ value: p.id, label: `${p.keyPrefix} ${p.name}` }))];
    const memberOptions: ComboboxOption[] = [{ value: ALL, label: t('everyone') }, ...members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id }))];
    const billableOptions = BILLABLE.map((value) => ({ value, label: t(`billableOption.${value}`) }));
    const picked = (options: ComboboxOption[], value: string) => options.find((o) => o.value === value) ?? null;
    const total = data?.total;

    return (
        <EntityListPage<TimeTotalsGroup>
            header={{ title: t('title'), description: t('description'), back }}
            kpis={
                <div className="space-y-default">
                    <TimeTabs affordances={affordances} />
                    <div className="flex flex-wrap items-end gap-default" data-testid="pm-time-totals-filters">
                        <FormField label={t('from')}>
                            <DatePicker id="pm-time-totals-from" value={parseYMD(from)} onChange={(d) => setFrom((was) => toYMD(d) ?? was)} />
                        </FormField>
                        <FormField label={t('to')}>
                            <DatePicker id="pm-time-totals-to" value={parseYMD(to)} onChange={(d) => setTo((was) => toYMD(d) ?? was)} />
                        </FormField>
                        <Combobox
                            id="pm-time-totals-project"
                            selected={picked(projectOptions, projectId)}
                            setSelected={(o) => setProjectId(o?.value ?? ALL)}
                            options={projectOptions}
                            caret
                            buttonProps={{ 'aria-label': t('project') }}
                        />
                        <Combobox id="pm-time-totals-person" selected={picked(memberOptions, userId)} setSelected={(o) => setUserId(o?.value ?? ALL)} options={memberOptions} caret buttonProps={{ 'aria-label': t('person') }} />
                        <Combobox
                            id="pm-time-totals-billable"
                            selected={picked(billableOptions, billable)}
                            setSelected={(o) => setBillable(BILLABLE.find((v) => v === o?.value) ?? 'all')}
                            options={billableOptions}
                            hideSearch
                            caret
                            buttonProps={{ 'aria-label': t('billableLabel') }}
                        />
                        <ToggleGroup
                            ariaLabel={t('groupBy')}
                            options={TIME_TOTALS_GROUPS.map((value) => ({ value, label: t(`groupByOption.${value}`) }))}
                            selected={groupBy}
                            selectAction={(v) => setGroupBy(TIME_TOTALS_GROUPS.find((g) => g === v) ?? 'project')}
                        />
                    </div>
                </div>
            }
            table={{
                data: data?.groups ?? [],
                columns,
                loading: isLoading,
                error: error ? timeRefusal(error, t('loadFailed')) : undefined,
                getRowId: (g) => g.key,
                selectionEnabled: false,
                emptyState: t('empty'),
                resourceName: (plural: boolean) => (plural ? t('resourcePlural') : t('resource')),
                'data-testid': 'pm-time-totals-table',
            }}
            tableFooter={
                total ? (
                    <p className="px-4 py-2 text-sm text-content-default" data-testid="pm-time-totals-total" role="status">
                        {[
                            t('total', { time: duration(total.minutes), billable: duration(total.billableMinutes), entries: total.entries }),
                            ...(rates ? [currency ? money(total.amountMinor) : t('noCurrency')] : []),
                            ...((total.noRateMinutes ?? 0) > 0 ? [t('noRateTotal', { time: duration(total.noRateMinutes ?? 0) })] : []),
                        ].join(' · ')}
                    </p>
                ) : null
            }
        />
    );
}
